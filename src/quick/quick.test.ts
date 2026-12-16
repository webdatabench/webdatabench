// The quick check end to end, offline: fake adapters answer from the frozen keys, a fake oracle answers for the key
// sources, and a fake probe provider serves the test site's own pages. No request leaves the process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Adapter, ExpectedField, ProviderId, Task, ToolData, ToolOutcome } from "../core/types.ts";
import { sourceMarkdown } from "../probes/oracle.ts";
import { pagesOf, type ProbePage } from "../probes/pages.ts";
import type { ProbeProvider } from "../probes/providers.ts";
import type { Fetch } from "../probes/run.ts";
import { Gate } from "../run/limits.ts";
import { frozenTasksSchema } from "../v3/freeze.ts";
import type { OracleTransport } from "../v3/oracle.ts";
import type { PoolSource } from "../v3/pool.ts";
import { API_UA } from "../v3/sources.ts";
import { DEFAULT_MAX_USD, EXIT, pacingOf, quick, type Deps } from "./index.ts";
import { assertQuickOutput, QUICK_KIND, QUICK_MARKER, quickCheckReason, refuseQuickCheck } from "./label.ts";
import { parseKeys, refreshWith, releaseKey } from "./refresh-keys.ts";
import { compare, group, summarize, VOID_LOST_SHARE } from "./report.ts";
import { readRows, ROWS_FILE } from "./run.ts";
import { rowSchema, SET_IDS, type QuickRow } from "./types.ts";
import { knownMovedKeys, v2Core, type RefreshedKeys } from "./v2.ts";
import { latestCampaign, QUICK_UA } from "./v3.ts";
import { allowedCore } from "../v3/phases.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const PROXY = { HTTPS_PROXY: "http://proxy.invalid:8080", NODE_USE_ENV_PROXY: "1" };
const ZEROS: Record<PoolSource, number> = { shopify: 0, appstore: 0, steam: 0, npm: 0, hn: 0, github: 0, crates: 0, mastodon: 0, bluesky: 0, huggingface: 0 };

/** Page text that shows one key field the way a page would. */
function shown(field: ExpectedField): string {
  switch (field.kind) {
    case "text":
    case "identifier":
      return field.accept[0];
    case "version":
    case "date":
      return field.value;
    case "number":
      return String(field.value);
    case "text-set":
      return field.items.join("\n");
    case "url-set":
      return field.urls.join("\n");
    case "none":
      return "";
    default: {
      const _exhaustive: never = field;
      return _exhaustive;
    }
  }
}
const pageOf = (task: Pick<Task, "expected">) => `# Page\n\n${task.expected.map(shown).join("\n\n")}\n`;
const ok = (data: ToolData, usd = 0.001): ToolOutcome => ({ kind: "ok", data, ms: 5, billing: { usd, basis: "reported", credits: null } });
const failed = (error: Extract<ToolOutcome, { kind: "error" }>["error"], status: number | null): ToolOutcome => ({ kind: "error", error, message: "fake failure", status, ms: 5, billing: { usd: 0, basis: "list-price", credits: null } });

type Behaviour = (task: Task) => ToolOutcome | "throw";
/** An adapter that finds the task behind each call's input and answers as `behave` says. It counts its calls. */
async function fakeAdapter(id: ProviderId, behave: Behaviour): Promise<Adapter & { readonly calls: string[] }> {
  const tasks = (await Promise.all((["scrape", "search", "map", "crawl"] as const).map((t) => v2Core(REPO, t)))).flat();
  const calls: string[] = [];
  const answer = (find: (t: Task) => boolean) => {
    const task = tasks.find(find);
    if (!task) throw new Error("the fake adapter was asked for a task it does not know");
    calls.push(task.id);
    const out = behave(task);
    if (out === "throw") throw new TypeError("fetch failed");
    return out;
  };
  return {
    id,
    displayName: `FAKE ${id}`,
    cohort: "content-api",
    apiVersion: "fake-quick",
    calls,
    scrape: async ({ url }) => answer((t) => t.input.track === "scrape" && t.input.url === url),
    search: async ({ query }) => answer((t) => t.input.track === "search" && t.input.query === query),
    map: async ({ site }) => answer((t) => t.input.track === "map" && t.input.site === site),
    crawl: async ({ site }) => answer((t) => t.input.track === "crawl" && t.input.site === site),
  };
}
/** The right answer for any v2 task, in the shape its track returns. */
function right(task: Task): ToolOutcome {
  const urls = task.expected.flatMap((f) => (f.kind === "url-set" ? f.urls : []));
  switch (task.track) {
    case "scrape":
      return ok({ track: "scrape", markdown: pageOf(task), finalUrl: task.input.track === "scrape" ? task.input.url : null });
    case "search":
      return ok({ track: "search", hits: [{ url: "https://docs.example/page", title: "Page", snippet: pageOf(task), content: null, publishedAt: null }] });
    case "map":
      return ok({ track: "map", urls });
    case "crawl":
      return ok({ track: "crawl", pages: urls.map((url) => ({ url, markdown: "# A page" })) });
    default: {
      const _exhaustive: never = task.track;
      return _exhaustive;
    }
  }
}

const right1 = (outcome: ToolOutcome | undefined): ToolOutcome => outcome ?? failed("unsupported", null);

type Run = { readonly code: number; readonly stdout: string; readonly stderr: string; readonly out: string; readonly rows: QuickRow[]; readonly summary: ReturnType<typeof summarize> & { identity: unknown } };
async function runQuick(args: readonly string[], overrides: Partial<Deps> & { adapter?: Adapter; out?: string }): Promise<Run> {
  const out = overrides.out ?? (await mkdtemp(join(tmpdir(), "wdb-quick-")));
  let stdout = "";
  let stderr = "";
  const adapter = overrides.adapter ?? (await fakeAdapter("firecrawl", right));
  const deps: Deps = {
    repo: REPO,
    env: {},
    adapters: { [adapter.id]: adapter },
    missingEnv: () => [],
    probeProviders: {},
    transport: async () => {
      throw new Error("no oracle in this test");
    },
    refreshKeys: async () => {
      throw new Error("no key refresh in this test");
    },
    now: () => new Date("2099-01-02T03:04:05Z"),
    stdout: (t) => (stdout += t),
    stderr: (t) => (stderr += t),
    gate: new Gate(8, 1000, 1000),
    oracleIntervalMs: ZEROS,
    oracleRetryMs: 0,
    ...overrides,
  };
  const code = await quick(["--provider", adapter.id, "--out", out, ...args], deps);
  const rows = await readRows(out);
  const summary = existsSync(join(out, "summary.json")) ? JSON.parse(await readFile(join(out, "summary.json"), "utf8")) : null;
  return { code, stdout, stderr, out, rows, summary };
}
const rowOf = (run: Run, taskId: string) => {
  const row = run.rows.find((r) => r.taskId === taskId);
  assert.ok(row, taskId);
  return row;
};

test("v2 map: one call per core task, checked against the frozen key, with a machine reason for every miss", async () => {
  const core = await v2Core(REPO, "map");
  const [broken, short, noisy, named] = core;
  assert.ok(broken && short && noisy && named);
  const urlsOf = (t: Task) => t.expected.flatMap((f) => (f.kind === "url-set" ? f.urls : []));
  const adapter = await fakeAdapter("firecrawl", (task) => {
    if (task.track !== "map") return right(task);
    if (task.id === broken.id) return failed("http-5xx", 502);
    if (task.id === short.id) return ok({ track: "map", urls: urlsOf(task).slice(0, 1) });
    if (task.id === noisy.id) return ok({ track: "map", urls: [...urlsOf(task), ...Array.from({ length: 40 }, (_, i) => `${task.input.track === "map" ? task.input.site : ""}made-up-${i}`)] });
    return right(task);
  });
  const run = await runQuick(["--sets", "v2-map"], { adapter });
  assert.equal(run.code, EXIT.ok);
  assert.equal(run.rows.length, core.length);
  assert.deepEqual(adapter.calls.slice().sort(), core.map((t) => t.id), "exactly one call per task");
  assert.equal(rowOf(run, broken.id).reason, "status-502");
  assert.match(rowOf(run, short.id).reason ?? "", /^url-recall:0\.\d\d<0\.90$/);
  assert.match(rowOf(run, noisy.id).reason ?? "", /^url-precision:0\.\d\d<0\.90$/);
  assert.equal(rowOf(run, named.id).verdict, "pass");
  const all = run.summary.sets.find((s) => s.id === "v2-map")?.all;
  assert.deepEqual([all?.pass, all?.total, all?.errors], [core.length - 3, core.length, { "http-5xx": 1 }]);
  assert.equal(all?.usd, Number(((core.length - 1) * 0.001).toFixed(6)));
  assert.equal(all?.reportedCostCalls, core.length - 1);
  // Every row is a stored body's hash, and the body is in the private folder, which ignores itself.
  const row = rowOf(run, named.id);
  assert.ok(row.call?.responseSha256 && row.call.privatePath);
  assert.match(await readFile(join(run.out, row.call.privatePath), "utf8"), /"track":"map"/);
  assert.equal(await readFile(join(run.out, "private", ".gitignore"), "utf8"), "*\n");
  assert.equal((await stat(join(run.out, row.call.privatePath))).mode & 0o077, 0, "bodies are owner-only");
  assert.match(run.stdout, /^QUICK CHECK\. Diagnostic only\./);
  assert.match(run.stdout, /v2-map\s+\(all\)\s+12\/15/);
});

test("v2 scrape and search: a key value that is absent, one that sits in the wrong part, and tasks a script cannot decide", async () => {
  const search = await v2Core(REPO, "search");
  const none = search.filter((t) => t.expected.some((f) => f.kind === "none"));
  const versioned = search.find((t) => t.expected.length === 1 && t.expected[0].kind === "version");
  const heading = search.find((t) => t.family === "docs-heading");
  assert.ok(versioned && heading && none.length > 0);
  const adapter = await fakeAdapter("firecrawl", (task) => {
    const version = task.expected[0].kind === "version" ? task.expected[0].value : "";
    if (task.id === versioned.id) return ok({ track: "search", hits: [{ url: `https://registry.example/pkg/${version}`, title: "A package", snippet: "No number in the text.", content: null, publishedAt: null }] });
    if (task.id === heading.id) return ok({ track: "search", hits: [{ url: "https://docs.example/", title: "Another page", snippet: "Nothing asked for.", content: null, publishedAt: null }] });
    if (task.family === "js-rendered-field") return failed("empty", null);
    return right(task);
  });
  const run = await runQuick(["--sets", "v2-search,v2-scrape"], { adapter });
  assert.equal(run.code, EXIT.ok);
  assert.equal(rowOf(run, versioned.id).reason, "wrong-field:version");
  assert.equal(rowOf(run, heading.id).reason, "key-absent:heading");
  for (const t of none) assert.deepEqual([rowOf(run, t.id).verdict, rowOf(run, t.id).reason], ["n/a", "script-cannot-decide"]);
  const scrape = run.summary.sets.find((s) => s.id === "v2-scrape");
  assert.equal(scrape?.families["js-rendered-field"]?.pass, 0);
  assert.deepEqual(scrape?.families["js-rendered-field"]?.errors, { empty: scrape?.families["js-rendered-field"]?.tasks });
  assert.ok(run.rows.filter((r) => r.set === "v2-scrape" && r.family === "js-rendered-field").every((r) => r.reason === "empty-body"));
  const searchAll = run.summary.sets.find((s) => s.id === "v2-search")?.all;
  assert.deepEqual([searchAll?.pass, searchAll?.total, searchAll?.notApplicable], [search.length - none.length - 2, search.length - none.length, none.length]);
  // Tasks a posted drift check found a moved key for are flagged, whatever their verdict.
  const moved = await knownMovedKeys(REPO);
  assert.ok(moved.size > 0);
  for (const r of run.rows) assert.equal(r.keyMoved, moved.has(r.taskId), r.taskId);
  assert.equal(searchAll?.movedKeys, search.filter((t) => moved.has(t.id)).length);
});

test("rows, the verdict list and the summary come out in the same order however the calls finished", async () => {
  const slowFirst = await fakeAdapter("firecrawl", right);
  const jitter = (adapter: Adapter, ms: (n: number) => number): Adapter => {
    let n = 0;
    const wait = () => new Promise((r) => setTimeout(r, Math.max(0, ms(n++))));
    return { ...adapter, map: async (args, ctx) => (await wait(), right1(await adapter.map?.(args, ctx))), crawl: async (args, ctx) => (await wait(), right1(await adapter.crawl?.(args, ctx))) };
  };
  const a = await runQuick(["--sets", "v2-map,v2-crawl"], { adapter: jitter(slowFirst, (n) => 20 - n) });
  const b = await runQuick(["--sets", "v2-crawl,v2-map"], { adapter: jitter(slowFirst, (n) => n) });
  const stable = (run: Run) => run.rows.map((r) => `${r.set} ${r.taskId} ${r.verdict}`);
  assert.deepEqual(stable(a), stable(b));
  assert.equal(await readFile(join(a.out, "verdicts.tsv"), "utf8"), await readFile(join(b.out, "verdicts.tsv"), "utf8"));
  assert.deepEqual(a.rows.map((r) => r.set), [...a.rows.map((r) => r.set)].sort((x, y) => SET_IDS.indexOf(x) - SET_IDS.indexOf(y)));
  for (const line of (await readFile(join(a.out, ROWS_FILE), "utf8")).split("\n").filter(Boolean)) assert.equal(rowSchema.parse(JSON.parse(line)).kind, QUICK_KIND);
});

test("a run that loses more than a tenth of its calls to our own network is void and exits non-zero; a second run calls only the lost ones", async () => {
  const core = await v2Core(REPO, "map");
  const down = new Set(core.slice(0, 2).map((t) => t.id));
  const flaky = await fakeAdapter("firecrawl", (task) => (down.has(task.id) ? "throw" : right(task)));
  const first = await runQuick(["--sets", "v2-map"], { adapter: flaky });
  assert.equal(first.code, EXIT.void);
  assert.ok(2 / core.length > VOID_LOST_SHARE);
  assert.match(first.stdout, /RUN VOID: 2 of 15 calls were lost to this machine's own network/);
  assert.equal(first.summary.void, true);
  assert.deepEqual(first.rows.filter((r) => r.verdict === "lost").map((r) => r.reason), ["error-network", "error-network"]);
  const lostGroup = first.summary.sets[0]?.all;
  assert.deepEqual([lostGroup?.pass, lostGroup?.total, lostGroup?.lost], [core.length - 2, core.length - 2, 2], "a lost call is never counted as a miss");

  const healthy = await fakeAdapter("firecrawl", right);
  const second = await runQuick(["--sets", "v2-map"], { adapter: healthy, out: first.out });
  assert.equal(second.code, EXIT.ok);
  assert.deepEqual(healthy.calls.slice().sort(), [...down].sort(), "only the lost tasks are called again");
  assert.equal(second.rows.length, core.length);
  assert.ok(second.rows.every((r) => r.verdict === "pass"));
  assert.match(second.stdout, /Every task passed\./);
});

test("spend is checked before every dispatch: past the limit nothing more is sent, and the run says so", async () => {
  const adapter = await fakeAdapter("firecrawl", (task) => ({ ...right(task), billing: { usd: 0.6, basis: "reported", credits: null } }));
  const run = await runQuick(["--sets", "v2-map", "--max-usd", "1"], { adapter, gate: new Gate(1, 1000, 1000) });
  assert.equal(run.code, EXIT.spend);
  assert.equal(adapter.calls.length, 2, "0.6 then 1.2: the third call is never sent");
  assert.equal(run.rows.length, 2);
  assert.match(run.stdout, /STOPPED: spend passed the \$1\.00 limit/);
  assert.equal(run.summary.sets[0]?.status, "partial");
  assert.equal(DEFAULT_MAX_USD, 2);
});

test("a quick check is labelled a diagnostic everywhere, never writes under results/ or site/, and the site data scripts refuse it", async () => {
  const run = await runQuick(["--sets", "v2-map", "--limit", "2"], {});
  const marker = JSON.parse(await readFile(join(run.out, QUICK_MARKER), "utf8"));
  assert.equal(marker.kind, QUICK_KIND);
  assert.equal(run.summary.kind, QUICK_KIND);
  assert.match(run.summary.notice, /not a campaign result/);
  assert.equal(run.rows.length, 2);
  assert.ok(run.rows.every((r) => r.kind === QUICK_KIND));
  for (const file of ["summary.json", "rows.jsonl", QUICK_MARKER, join("private", "bodies")]) assert.match(quickCheckReason(join(run.out, file)) ?? "", /quick-check/);
  assert.throws(() => refuseQuickCheck(run.out), /Diagnostic only/);
  assert.equal(quickCheckReason(join(REPO, "results", "wb-v2-final", "summary.json")), null, "a campaign result is not mistaken for one");
  // A summary copied out of its folder still says what it is.
  const loose = join(await mkdtemp(join(tmpdir(), "wdb-loose-")), "summary.json");
  await writeFile(loose, await readFile(join(run.out, "summary.json")));
  assert.match(quickCheckReason(loose) ?? "", /quick-check file/);

  for (const inside of ["results/quick", "results/raw-private/quick", "site/src/data/addons/quick", "results"]) {
    assert.throws(() => assertQuickOutput(REPO, join(REPO, inside)), /A quick check is a diagnostic/, inside);
    const refused = await runQuick(["--sets", "v2-map"], { out: join(REPO, inside) });
    assert.equal(refused.code, EXIT.refused, inside);
  }
  assert.equal(existsSync(join(REPO, "results", "quick")), false);
  assertQuickOutput(REPO, join(REPO, "tmp", "quick", "x"));

  // The three scripts that turn result folders into site data stop before reading one.
  const script = (name: string, args: string[]) => spawnSync(process.execPath, ["--experimental-strip-types", join(REPO, "scripts", name), ...args], { cwd: REPO, encoding: "utf8" });
  const v3 = script("v3-site-data.mjs", ["--check", run.out]);
  assert.notEqual(v3.status, 0);
  assert.match(v3.stderr, /quick-check folder.*Diagnostic only/s);
  const v2 = script("site-data-v2.mjs", [join(run.out, "summary.json")]);
  assert.notEqual(v2.status, 0);
  assert.match(v2.stderr, /Diagnostic only/);
  // The site's own guard names the same marker and kind.
  const guard = await readFile(join(REPO, "site", "src", "lib", "quick-guard.ts"), "utf8");
  assert.ok(guard.includes(`"${QUICK_KIND}"`) && guard.includes(`"${QUICK_MARKER}"`));
});

test("--compare prints what flipped since an earlier run, task by task; --report rebuilds the table without a call", async () => {
  const core = await v2Core(REPO, "map");
  const [a, b] = core;
  assert.ok(a && b);
  const before = await runQuick(["--sets", "v2-map"], { adapter: await fakeAdapter("firecrawl", (t) => (t.id === a.id ? failed("timeout", null) : right(t))) });
  const after = await runQuick(["--sets", "v2-map", "--compare", before.out], { adapter: await fakeAdapter("firecrawl", (t) => (t.id === b.id ? failed("blocked", 403) : right(t))) });
  assert.match(after.stdout, /15 tasks in both, 1 now pass that missed, 1 now miss that passed, 0 other changes\./);
  assert.match(after.stdout, new RegExp(`v2-map\\s+${a.id}\\s+miss -> pass\\s+error-timeout`));
  assert.match(after.stdout, new RegExp(`v2-map\\s+${b.id}\\s+pass -> miss\\s+status-403`));
  assert.deepEqual(compare(before.rows, after.rows).flips.map((f) => `${f.before}>${f.after}`).sort(), ["miss>pass", "pass>miss"]);
  assert.deepEqual(compare(after.rows, after.rows).flips, []);

  const silent = await fakeAdapter("firecrawl", right);
  const report = await runQuick(["--report", "--compare", before.out], { adapter: silent, out: after.out });
  assert.equal(report.code, EXIT.ok);
  assert.equal(silent.calls.length, 0);
  assert.match(report.stdout, /v2-map\s+\(all\)\s+14\/15/);
  assert.match(report.stdout, /1 now pass that missed/);
});

test("a folder keeps one measurement: other settings are refused, and usage errors name what is wrong", async () => {
  const first = await runQuick(["--sets", "v2-map", "--limit", "1"], {});
  const other = await runQuick(["--sets", "v2-map", "--lane", "recommended"], { out: first.out });
  assert.equal(other.code, EXIT.usage);
  assert.match(other.stderr, /already holds a quick check made with other settings/);
  for (const [args, message] of [
    [["--sets", "v9"], /unknown set: v9/],
    [["--lane", "tuned"], /--lane must be one of default, recommended/],
    [["--max-usd", "0"], /--max-usd must be a positive number/],
    [["--nope"], /Unknown option '--nope'/],
  ] as const) {
    const run = await runQuick(args, {});
    assert.equal(run.code, EXIT.usage);
    assert.match(run.stderr, message);
  }
  const keyless = await runQuick(["--sets", "v2-map"], { missingEnv: () => ["FAKE_API_KEY"] });
  assert.equal(keyless.code, EXIT.usage);
  assert.match(keyless.stderr, /firecrawl needs FAKE_API_KEY in the environment/);
  // v2 and the probes have no recommended lane; they say so and call nothing.
  const adapter = await fakeAdapter("firecrawl", right);
  const lane = await runQuick(["--sets", "v2-map,probes", "--lane", "recommended"], { adapter });
  assert.equal(adapter.calls.length, 0);
  assert.deepEqual(lane.summary.sets.map((s) => s.status), ["not-run", "not-run"]);
  assert.match(lane.stdout, /v2-map: not run\. v2 has no recommended lane/);
});

test("providers/quick-limits.json paces every provider, with the harness default where no limit is documented", async () => {
  assert.deepEqual(await pacingOf(REPO, "spider").then((p) => [p.concurrency, p.perSecond, p.burst]), [2, 1, 1]);
  assert.ok((await pacingOf(REPO, "jina")).perSecond < 1);
});

// ---------- v3 scrape ----------

const hnBody = (id: string, title: string) => JSON.stringify({ id: Number(id), title, by: "pg", url: "https://www.example.org/a/b", type: "story" });
async function v3Core() {
  const campaign = await latestCampaign(REPO);
  // The core the campaign scored after its controls, which is the set a quick check runs.
  const core = frozenTasksSchema.parse((await allowedCore(join(REPO, "results", "campaign-v3", campaign))).core);
  return { campaign, core, hn: core.filter((t) => t.source === "hn").sort((a, b) => (a.task.id < b.task.id ? -1 : 1)) };
}

test("v3 scrape: the key is fetched live for each task, the matrix settings are sent, and a missing key is never the provider's miss", async () => {
  const { core, hn } = await v3Core();
  const [present, absent, erroring] = hn;
  assert.ok(present && absent && erroring && hn.length >= 3);
  const seen: { url: string; ua: string | undefined }[] = [];
  const transport: OracleTransport = async (request) => {
    seen.push({ url: request.url, ua: request.headers["user-agent"] });
    const id = /hacker-news\.firebaseio\.com\/v0\/item\/(\d+)\.json/.exec(request.url)?.[1];
    if (id) return { status: 200, headers: {}, body: hnBody(id, `Live title ${id}`) };
    if (request.url.includes("crates.io")) throw new TypeError("fetch failed");
    return { status: 404, headers: {}, body: "{}" };
  };
  const settings: unknown[] = [];
  const adapter: Adapter & { calls: string[] } = {
    id: "firecrawl", displayName: "FAKE firecrawl", cohort: "content-api", apiVersion: "fake-quick", calls: [],
    scrape: async ({ url }, ctx) => {
      adapter.calls.push(url);
      settings.push(ctx.scrapeSettings);
      const id = new URL(url).searchParams.get("id") ?? "";
      if (url === erroring.task.pageUrl) return failed("blocked", 403);
      return ok({ track: "scrape", markdown: url === absent.task.pageUrl ? "pg | example.org | a page without its title" : `# Live title ${id}\n\nby pg (example.org)`, finalUrl: url });
    },
  };
  const run = await runQuick(["--sets", "v3-scrape"], { adapter, env: PROXY, transport });
  assert.equal(run.code, EXIT.ok, run.stderr);
  assert.equal(run.rows.length, core.length);
  assert.deepEqual(adapter.calls.slice().sort(), hn.map((t) => t.task.pageUrl).sort(), "a provider is called only where a key was fetched");
  assert.deepEqual([rowOf(run, present.task.id).verdict, rowOf(run, present.task.id).keySource, rowOf(run, present.task.id).keyMoved], ["pass", "live-oracle", true]);
  assert.deepEqual([rowOf(run, absent.task.id).verdict, rowOf(run, absent.task.id).reason], ["miss", "key-absent:title"]);
  assert.deepEqual([rowOf(run, erroring.task.id).verdict, rowOf(run, erroring.task.id).reason], ["miss", "status-403"]);
  const byVerdict = (v: string) => run.rows.filter((r) => r.verdict === v);
  assert.ok(byVerdict("no-key").every((r) => r.reason === "oracle-http-404" && r.call === null));
  assert.ok(byVerdict("lost").length > 0 && byVerdict("lost").every((r) => r.family === "crates" && r.reason === "oracle-network"));
  const families = run.summary.sets[0]?.families ?? {};
  assert.deepEqual([families.hn?.pass, families.hn?.total], [hn.length - 2, hn.length]);
  assert.deepEqual([families.npm?.total, families.npm?.noKey], [0, families.npm?.tasks]);
  // The request is the campaign's raw call: the frozen matrix row's settings, and nothing tuned.
  assert.deepEqual(settings[0], { location: { kind: "country", country: "US" }, cache: { kind: "off" } });
  // The upstream maintainer's contact address never goes out with a quick check's key requests.
  assert.ok(seen.length > 0 && seen.every((s) => s.ua !== API_UA));
  assert.ok(seen.some((s) => s.ua === QUICK_UA));
  // The session's call log, the oracle's records and the bodies all stay in the private folder.
  assert.deepEqual((await readdir(run.out)).sort(), [QUICK_MARKER, "private", "rows.jsonl", "summary.json", "verdicts.tsv"].sort());
  const body = rowOf(run, present.task.id).call?.privatePath ?? "";
  assert.ok(body.startsWith("private/"));
  assert.match(await readFile(join(run.out, body), "utf8"), /Live title/);
});

test("a set that needs the oracle is refused without a proxy, and a proxy fetch would bypass refuses the whole run", async () => {
  const adapter = await fakeAdapter("firecrawl", right);
  const transport: OracleTransport = async () => assert.fail("no key source is dialed without a proxy");
  const run = await runQuick(["--sets", "v2-map,v3-scrape", "--limit", "1"], { adapter, transport, env: {} });
  assert.equal(run.code, EXIT.refused);
  assert.match(run.stdout, /v3-scrape: not run\. refused: this set reads official key sources, and no proxy is set/);
  assert.deepEqual(run.rows.map((r) => r.set), ["v2-map"], "the set that needs no oracle still runs");
  const refresh = await runQuick(["--sets", "v2-map", "--refresh-keys"], { adapter, env: {}, refreshKeys: async () => assert.fail("no key refresh without a proxy") });
  assert.equal(refresh.code, EXIT.refused);
  assert.equal(refresh.rows.length, 0);
  const bypass = await runQuick(["--sets", "v2-map"], { adapter, env: { HTTPS_PROXY: PROXY.HTTPS_PROXY } });
  assert.equal(bypass.code, EXIT.usage);
  assert.match(bypass.stderr, /NODE_USE_ENV_PROXY is not 1/);
});

test("v3 scrape on the recommended lane sends the provider's own documented request; a provider without a matrix row is not run", async () => {
  const { hn } = await v3Core();
  const transport: OracleTransport = async (request) => {
    const id = /item\/(\d+)\.json/.exec(request.url)?.[1];
    return id ? { status: 200, headers: {}, body: hnBody(id, `Live title ${id}`) } : { status: 404, headers: {}, body: "{}" };
  };
  const extras: unknown[] = [];
  const adapter: Adapter = { id: "linkup", displayName: "FAKE", cohort: "content-api", apiVersion: "fake-quick", scrape: async ({ url }, ctx) => (extras.push(ctx.scrapeSettings?.extra), ok({ track: "scrape", markdown: "nothing", finalUrl: url })) };
  const run = await runQuick(["--sets", "v3-scrape", "--lane", "recommended"], { adapter, env: PROXY, transport });
  assert.equal(run.code, EXIT.ok, run.stderr);
  const recommended = JSON.parse(await readFile(join(REPO, "providers", "v3-recommended", "linkup.json"), "utf8")) as { request: object };
  assert.equal(extras.length, hn.length);
  assert.deepEqual(extras[0], recommended.request);
  assert.ok(Object.keys(recommended.request).length > 0);
  assert.ok(run.rows.filter((r) => r.call).every((r) => r.lane === "recommended" && r.verdict === "miss"));

  const unknown: Adapter = { ...adapter, id: "exa" };
  const none = await runQuick(["--sets", "v3-scrape"], { adapter: unknown, env: PROXY, transport });
  assert.equal(none.code, EXIT.refused, "a check that checked nothing is not a pass");
  assert.match(none.stdout, /v3-scrape: not run\. the settings matrix .* has no row for exa/);
  assert.match(none.stdout, /No task ran, so nothing was checked\./);
  assert.doesNotMatch(none.stdout, /Every task passed/);
});

test("v3 scrape: a provider added by a later campaign runs the posted campaign's tasks with the row that campaign froze", async () => {
  const { core } = await v3Core();
  const transport: OracleTransport = async () => ({ status: 404, headers: {}, body: "{}" });
  const adapter: Adapter = { id: "spider", displayName: "FAKE", cohort: "content-api", apiVersion: "fake-quick", scrape: async ({ url }) => ok({ track: "scrape", markdown: "none", finalUrl: url }) };
  const run = await runQuick(["--sets", "v3-scrape"], { adapter, env: PROXY, transport });
  assert.equal(run.rows.length, core.length);
  assert.match(run.stdout, /spider's settings row was frozen later, by campaign 20261215-spider/);
});

// ---------- probes ----------

const KEY_VAR = "QUICK_TEST_PROVIDER_KEY";
const probeProvider = (refuseExtraction = false): ProbeProvider => ({
  id: "firecrawl", origin: "https://api.provider.invalid", key: KEY_VAR, costBasis: "reported", sources: ["https://provider.invalid/docs"],
  request: ({ probe, url, extraction }) => ({ path: probe === "extraction" ? "/extract" : "/scrape", body: { url, schema: extraction?.name } }),
  read: (body) => {
    const b = body as { content?: string; extracted?: unknown; usd?: number };
    return { content: b.content ?? "", extracted: b.extracted, failure: null, usd: b.usd ?? 0 };
  },
  notOnAccount: (status) => (refuseExtraction && status === 402 ? "extraction is not on this account" : null),
});

test("probes: the test site's pages, answers from the seed, one call each and in order; freshness is left out", async () => {
  process.env[KEY_VAR] = "test-only-placeholder";
  const campaign = "20990102q";
  const pages = new Map((["speed", "rendering", "fidelity", "extraction"] as const).flatMap((p) => pagesOf(p, campaign)).map((p): [string, ProbePage] => [p.url, p]));
  const order: string[] = [];
  const swapped = pagesOf("extraction", campaign).find((p) => p.family === "article");
  assert.ok(swapped);
  const fetch: Fetch = async (_url, init) => {
    const page = pages.get((JSON.parse(String(init.body)) as { url: string }).url);
    assert.ok(page);
    order.push(page.id);
    if (page.probe === "rendering") return Response.json({ content: "A page that never ran its script.", usd: 0.002 });
    if (page.probe === "extraction") {
      const expected = page.extraction?.expected ?? {};
      return Response.json({ extracted: page.id === swapped.id ? { ...expected, title: expected.author, headline: expected.title } : expected, usd: 0.01 });
    }
    return Response.json({ content: page.family === "blog" ? "" : sourceMarkdown(page, "main"), usd: 0.001 });
  };
  const adapter = await fakeAdapter("firecrawl", right);
  const run = await runQuick(["--sets", "probes"], { adapter, probeProviders: { firecrawl: probeProvider() }, probeFetch: fetch });
  assert.equal(run.code, EXIT.ok, run.stderr);
  assert.equal(run.rows.length, 30 + 16 + 21 + 21);
  assert.deepEqual(order, [...pages.values()].map((p) => p.id), "pages are called one at a time, in the probes' own order");
  assert.ok(run.rows.every((r) => r.keySource === "seed" && r.keyMoved === null && !r.taskId.startsWith("freshness")));
  const families = run.summary.sets[0]?.families ?? {};
  assert.deepEqual([families["speed/product"]?.pass, families["speed/product"]?.total], [9, 9]);
  assert.deepEqual([families["speed/blog"]?.pass, families["speed/blog"]?.errors], [0, { empty: 6 }]);
  assert.deepEqual([families["rendering/js"]?.pass, families["rendering/js"]?.total], [0, 4]);
  assert.ok(run.rows.filter((r) => r.family === "rendering/js").every((r) => r.reason === "key-absent:rendered-value"));
  assert.equal(rowOf(run, swapped.id).reason, "wrong-field:title", "the title came back, under another name");
  assert.equal(run.summary.usd, Number((30 * 0.001 + 16 * 0.002 + 21 * 0.001 + 21 * 0.01).toFixed(6)));
  assert.match(run.stdout, /probes: run, .*Seeds wdb-20990102q-<track>-<n>/);

  // A track the account's plan does not include stops at the call that says so. It is neither a miss nor lost.
  const refusing: Fetch = async (url, init) => (String(url).endsWith("/extract") ? new Response("upgrade your plan", { status: 402 }) : fetch(url, init));
  const refusedRun = await runQuick(["--sets", "probes", "--probes", "speed,extraction"], { adapter, probeProviders: { firecrawl: probeProvider(true) }, probeFetch: refusing });
  const extraction = refusedRun.rows.filter((r) => r.family.startsWith("extraction/"));
  assert.equal(extraction.length, 21);
  assert.ok(extraction.every((r) => r.verdict === "n/a" && r.reason === "not-on-account"));
  assert.equal(extraction.filter((r) => r.call !== null).length, 1);
  assert.equal(refusedRun.summary.void, false);

  const none = await runQuick(["--sets", "probes"], { adapter });
  assert.match(none.stdout, /probes: not run\. src\/probes\/providers\.ts has no entry for firecrawl/);
  delete process.env[KEY_VAR];
});

// ---------- keys ----------

test("--refresh-keys checks against keys resolved again, and says which moved; a key that cannot be resolved keeps the frozen one", async () => {
  const core = await v2Core(REPO, "scrape");
  const [moved, same, unresolved] = core.filter((t) => t.expected.length === 1 && t.expected[0].kind === "text");
  assert.ok(moved && same && unresolved);
  const fresh: Task["expected"] = [{ kind: "text", name: moved.expected[0].name, accept: ["A heading that changed since the freeze"] }];
  const keys: RefreshedKeys = { ...Object.fromEntries(core.map((t) => [t.id, { kind: "ok", expected: t.expected } as const])), [moved.id]: { kind: "ok", expected: fresh }, [unresolved.id]: { kind: "failed", error: "HTTP 503" } };
  const asked: string[][] = [];
  // The provider returns the page as it is today: the new heading for the task whose key moved.
  const adapter = await fakeAdapter("firecrawl", (task) => (task.id === moved.id ? right({ ...task, expected: fresh }) : right(task)));
  const run = await runQuick(["--sets", "v2-scrape", "--refresh-keys"], { adapter, env: PROXY, refreshKeys: async ({ tracks }) => (asked.push([...tracks]), keys) });
  assert.equal(run.code, EXIT.ok, run.stderr);
  assert.deepEqual(asked, [["scrape"]]);
  assert.deepEqual([rowOf(run, moved.id).verdict, rowOf(run, moved.id).keySource, rowOf(run, moved.id).keyMoved], ["pass", "refreshed", true]);
  assert.deepEqual([rowOf(run, same.id).keySource, rowOf(run, same.id).keyMoved], ["refreshed", false]);
  assert.equal(rowOf(run, unresolved.id).keySource, "frozen");
  assert.match(run.stdout, /Keys resolved again from their official sources; 1 could not be and keep the frozen key\./);
  // Against the frozen keys the same page is a miss, flagged only where a posted drift check already found it.
  const frozen = await runQuick(["--sets", "v2-scrape"], { adapter: await fakeAdapter("firecrawl", (task) => (task.id === moved.id ? right({ ...task, expected: fresh }) : right(task))) });
  assert.deepEqual([rowOf(frozen, moved.id).verdict, rowOf(frozen, moved.id).keySource], ["miss", "frozen"]);
  // The two cannot share a folder.
  assert.equal((await runQuick(["--sets", "v2-scrape"], { adapter, out: run.out })).code, EXIT.usage);
});

test("a key refresh resolves each recipe, falls back for a release older than the recipe's age rule, and records failures", async () => {
  const search = await v2Core(REPO, "search");
  const release = search.find((t) => t.family === "fresh");
  const version = search.find((t) => t.family === "registry-version");
  const other = search.find((t) => t.family === "entity-facts");
  assert.ok(release && version && other);
  const keys = await refreshWith({
    tasks: [release, version, other],
    recipes: { [release.id]: { kind: "release", repo: "owner/repo" }, [version.id]: { kind: "registry", ecosystem: "hex", name: "phoenix" } },
    resolvers: {
      resolve: async (recipe) => {
        if (recipe.kind === "release") throw new Error(`No stable release in last 14 days: ${recipe.repo}`);
        return { expected: [{ kind: "version", name: "version", value: "9.9.9" }] };
      },
      latestRelease: async () => ({ tag_name: "v9.0.0", published_at: "2099-01-01T10:00:00Z", draft: false, prerelease: false }),
    },
  });
  assert.deepEqual(keys[release.id], { kind: "ok", expected: [{ kind: "text", name: "tag", accept: ["v9.0.0"] }, { kind: "date", name: "publishedDate", value: "2099-01-01" }] });
  assert.deepEqual(keys[version.id], { kind: "ok", expected: [{ kind: "version", name: "version", value: "9.9.9" }] });
  assert.deepEqual(keys[other.id], { kind: "failed", error: "no recipe in provenance.json" });
  assert.throws(() => releaseKey(release, { tag_name: "v9", published_at: "2099-01-01T00:00:00Z", draft: false, prerelease: true }), /No stable latest release/);
  // A stored key file is parsed as keys again, and a malformed key is refused.
  assert.deepEqual(parseKeys(JSON.stringify(keys), [release, version, other]), keys);
  assert.throws(() => parseKeys(JSON.stringify({ [version.id]: { kind: "ok", expected: [{ kind: "version", name: "version" }] } }), [version]));
  // The child refuses to run without a proxy, before it imports the resolver.
  const dir = await mkdtemp(join(tmpdir(), "wdb-refresh-"));
  await mkdir(dir, { recursive: true });
  const child = spawnSync(process.execPath, ["--experimental-strip-types", join(REPO, "src", "quick", "refresh-keys.ts"), "--refresh", REPO, "search", join(dir, "search.json")], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /no proxy is set/);
  assert.equal(existsSync(join(dir, "search.json")), false);
});

test("a group counts only pass and miss in its score, and reads call times by nearest rank", () => {
  const row = (verdict: QuickRow["verdict"], ms: number | null, extra: Partial<QuickRow> = {}): QuickRow => ({
    kind: QUICK_KIND, set: "v2-map", taskId: `t-${verdict}-${ms}`, family: "f", provider: "p", lane: "default", verdict, reason: verdict === "pass" ? null : "x", keySource: "frozen", keyMoved: false, startedAt: "2099-01-01T00:00:00.000Z",
    call: ms === null ? null : { ms, status: verdict === "pass" ? "ok" : 500, errorClass: verdict === "pass" ? null : "http-5xx", usd: 0.25, costBasis: "list-price", responseSha256: null, privatePath: null }, ...extra,
  });
  const g = group([row("pass", 100), row("pass", 300), row("miss", 200, { keyMoved: true }), row("n/a", 50), row("no-key", null), row("lost", null)]);
  assert.deepEqual([g.tasks, g.pass, g.total, g.notApplicable, g.noKey, g.lost], [6, 2, 3, 1, 1, 1]);
  assert.deepEqual([g.medianMs, g.p95Ms, g.calls, g.usd, g.reportedCostCalls], [100, 300, 4, 1, 0]);
  assert.deepEqual([g.movedKeys, g.movedKeyMisses, g.errors], [1, 1, { "http-5xx": 2 }]);
  const s = summarize({ rows: [row("pass", 1), row("lost", null)], provider: "p", lane: "default", sets: [{ id: "v2-map", status: "ran", reason: null, notes: [], wallMs: 1 }], stoppedForSpend: false, maxUsd: 2 });
  assert.equal(s.void, true);
  assert.equal(s.lostShare, 0.5);
});
