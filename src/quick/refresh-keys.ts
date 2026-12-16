// `--refresh-keys`: resolves the v2 core keys again from their official sources, with the recipes that built them
// (results/campaign-v2/banks/provenance.json, src/tasks/resolve.ts). It runs as a child process in a private folder,
// because the resolver caches under ./tasks/cache and reads `--refresh` from its own command line. Every request goes
// through the proxy from the standard variables; without one the child refuses to start. It never changes a frozen key.
//
//   node --experimental-strip-types src/quick/refresh-keys.ts --refresh <repo> <track,track> <out.json>
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { taskSchema } from "../core/schema.ts";
import type { Task, Track } from "../core/types.ts";
import { provenanceSchema, type Recipe } from "../tasks/schema.ts";
import { egressFromEnv } from "../v3/proxy.ts";
import { v2Core, type RefreshedKey, type RefreshedKeys } from "./v2.ts";
import { QUICK_UA } from "./v3.ts";

const releaseSchema = z.object({ tag_name: z.string(), published_at: z.string(), draft: z.boolean(), prerelease: z.boolean() });

/**
 * The release recipe refuses a release older than 14 days, a rule for picking fresh tasks. Asked weeks later it would
 * refuse most repos, so a refresh reads the same endpoint without that rule and fills the same two fields, as
 * scripts/v2-spider-drift.mjs does.
 */
export function releaseKey(frozen: Task, data: unknown): Task["expected"] {
  const release = releaseSchema.parse(data);
  if (release.draft || release.prerelease) throw new Error("No stable latest release");
  const [first, ...rest] = frozen.expected.map((f) => (f.name === "tag" && f.kind === "text" ? { ...f, accept: [release.tag_name] as [string] } : f.name === "publishedDate" && f.kind === "date" ? { ...f, value: release.published_at.slice(0, 10) } : f));
  if (!first) throw new Error("the frozen task has no fields");
  return [first, ...rest];
}

export type Resolvers = {
  readonly resolve: (recipe: Recipe) => Promise<Pick<Task, "expected">>;
  readonly latestRelease: (repo: string) => Promise<unknown>;
};

/** One key per task: the recipe resolved now, or why it could not be. A failure never stops the others. */
export async function refreshWith({ tasks, recipes, resolvers, report }: { tasks: readonly Task[]; recipes: Readonly<Record<string, Recipe>>; resolvers: Resolvers; report?: (line: string) => void }): Promise<RefreshedKeys> {
  const out: Record<string, RefreshedKey> = {};
  for (const task of tasks) {
    const recipe = recipes[task.id];
    try {
      if (!recipe) throw new Error("no recipe in provenance.json");
      let expected: Task["expected"];
      try {
        expected = (await resolvers.resolve(recipe)).expected;
      } catch (error) {
        if (recipe.kind !== "release" || !(error instanceof Error) || !/No stable release in last 14 days/.test(error.message)) throw error;
        expected = releaseKey(task, await resolvers.latestRelease(recipe.repo));
      }
      out[task.id] = { kind: "ok", expected };
    } catch (error) {
      out[task.id] = { kind: "failed", error: (error instanceof Error ? error.message : String(error)).slice(0, 300) };
    }
    report?.(`${out[task.id]?.kind === "ok" ? "key  " : "ERROR"} ${task.id}`);
  }
  return out;
}

const storedKeys = z.record(z.string(), z.discriminatedUnion("kind", [z.object({ kind: z.literal("ok"), expected: z.unknown() }), z.object({ kind: z.literal("failed"), error: z.string() })]));
/** A stored key file. Each key is parsed as its task's `expected`, so a malformed one never reaches a check. */
export function parseKeys(body: string, tasks: readonly Task[]): RefreshedKeys {
  const stored = storedKeys.parse(JSON.parse(body));
  const out: Record<string, RefreshedKey> = {};
  for (const task of tasks) {
    const key = stored[task.id];
    if (key) out[task.id] = key.kind === "ok" ? { kind: "ok", expected: taskSchema.parse({ ...task, expected: key.expected }).expected } : key;
  }
  return out;
}

/** Runs the child and reads what it wrote. Keys already resolved in this folder are reused. */
export async function refreshKeys({ repo, tracks, privateRoot, report }: { repo: string; tracks: readonly Track[]; privateRoot: string; report?: (line: string) => void }): Promise<RefreshedKeys> {
  const cwd = join(privateRoot, "key-refresh");
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const out: RefreshedKeys[] = [];
  for (const track of tracks) {
    const file = join(cwd, `${track}.json`);
    const tasks = await v2Core(repo, track);
    let body: string | null = null;
    try {
      body = await readFile(file, "utf8");
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e;
    }
    if (body === null) {
      const code = await new Promise<number | null>((done, fail) => {
        const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(import.meta.url), "--refresh", repo, track, file], { cwd, stdio: ["ignore", "ignore", "pipe"] });
        child.stderr.setEncoding("utf8").on("data", (text: string) => text.split("\n").filter(Boolean).forEach((line) => report?.(line)));
        child.on("error", fail).on("exit", done);
      });
      if (code !== 0) throw new Error(`the key refresh for ${track} exited ${code}`);
      body = await readFile(file, "utf8");
    }
    out.push(parseKeys(body, tasks));
  }
  return Object.assign({}, ...out);
}

async function child(argv: readonly string[]): Promise<void> {
  const [repo, tracks, file] = argv.filter((a) => a !== "--refresh");
  if (!repo || !tracks || !file || !process.argv.includes("--refresh")) throw new Error("usage: refresh-keys.ts --refresh <repo> <track,track> <out.json>");
  if (egressFromEnv(process.env).kind !== "proxy") throw new Error("a key refresh reads official sources and target pages, and no proxy is set: set HTTPS_PROXY and NODE_USE_ENV_PROXY=1");
  // The resolver's own User-Agent names the upstream maintainer. A check run by anyone else must not send it.
  const send = globalThis.fetch;
  globalThis.fetch = (input, init = {}) => send(input, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers).entries()), "user-agent": QUICK_UA } });
  const { resolve } = await import("../tasks/resolve.ts");
  const { getJson } = await import("../tasks/io.ts");
  const recipes = provenanceSchema.parse(JSON.parse(await readFile(join(repo, "results/campaign-v2/banks/provenance.json"), "utf8"))).recipes;
  const tasks = (await Promise.all(tracks.split(",").map((t) => v2Core(repo, z.enum(["scrape", "search", "map", "crawl"]).parse(t))))).flat();
  const keys = await refreshWith({ tasks, recipes, resolvers: { resolve, latestRelease: async (name) => (await getJson(`https://api.github.com/repos/${name}/releases/latest`)).data }, report: (line) => process.stderr.write(`${line}\n`) });
  await writeFile(file, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  child(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
