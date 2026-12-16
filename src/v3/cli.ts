// `npm run v3 -- <freeze|pilot|controls|run|report> --campaign <id>`. Paid commands (pilot, run) load provider keys
// from WEB_BENCH_ENV_FILE (default /home/leo/web-bench/.env) into this process only; nothing prints or stores a
// secret. One command per campaign at a time (a lock file in the campaign directory); provider spend across
// campaigns is held by the shared wallet ledger in results/v3-wallets/, whose per-provider lock covers every call.
import { execFileSync, spawnSync } from "node:child_process";
import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { adapters as registry, missingEnv } from "../adapters/index.ts";
import type { Adapter } from "../core/types.ts";
import { acquireLock } from "../run/storage.ts";
import { launchBrowser } from "./browse.ts";
import { configuredCredentials, findLeaks } from "./credentials.ts";
import { fidelityGate, UPSTREAM_MODEL_BACKEND } from "./fidelity.ts";
import { campaignPaths, freeze } from "./freeze.ts";
import { V3_PROVIDERS, type V3ProviderId } from "./matrix.ts";
import { liveTransport, realClock } from "./oracle.ts";
import { browserPages } from "./pages.ts";
import { egressFromEnv } from "./proxy.ts";
import { V3_RUN_PREFIX } from "./profile.ts";
import { buildRows, campaignProviders, fidelityFile, refreshKeys, runControls, runCore, runIds, runPilot, type Deps } from "./phases.ts";
import { WALLET_DIR } from "./wallet.ts";

const COMMANDS = ["freeze", "keys", "pilot", "controls", "fidelity", "run", "report"] as const;
type Command = (typeof COMMANDS)[number];
const isCommand = (s: string | undefined): s is Command => COMMANDS.some((c) => c === s);
const isProvider = (s: string): s is V3ProviderId => V3_PROVIDERS.some((p) => p === s);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    campaign: { type: "string" },
    from: { type: "string" },
    inputs: { type: "string" },
    against: { type: "string" },
    providers: { type: "string" },
    repair: { type: "string" },
    phase: { type: "string", default: "core" },
    client: { type: "string", default: "ms-a2" },
  },
});
const command = positionals[0];
const campaign = values.campaign;
if (!isCommand(command) || !campaign) {
  process.stderr.write(`usage: npm run v3 -- <${COMMANDS.join("|")}> --campaign <id> [--from <campaign>] [--inputs v3.2|v3.3] [--against <campaign>] [--providers a,b] [--repair taskId,...] [--phase core|pilot]\n`);
  process.exit(2);
}
const REPO = new URL("../../", import.meta.url).pathname;
const ENV_FILE = process.env.WEB_BENCH_ENV_FILE ?? "/home/leo/web-bench/.env";
const out = (line: object) => process.stdout.write(`${JSON.stringify(line)}\n`);

const only = values.providers?.split(",").map((p) => {
  if (!isProvider(p)) throw new Error(`not a v3 provider: ${p}`);
  return p;
});

const MODEL_BASE_URL = process.env.WDB_MODEL_BASE_URL ?? "http://127.0.0.1:8317";

/**
 * How the agent model is reached: the `backend` field of the endpoint's GET /v1/models (scripts/model-shim.mjs reports
 * one), or the upstream OpenAI-compatible proxy when the endpoint names none. Recorded in every run manifest.
 */
async function modelBackend(token: string): Promise<string> {
  const res = await fetch(`${MODEL_BASE_URL}/v1/models`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`the model endpoint answered GET /v1/models with HTTP ${res.status}`);
  const body: unknown = await res.json().catch(() => null);
  const backend = typeof body === "object" && body !== null && "backend" in body && typeof body.backend === "string" ? body.backend : null;
  return backend ?? UPSTREAM_MODEL_BACKEND;
}

/** The proxy credential, from the shell or the local proxy config, never printed. */
function modelToken(): string {
  return process.env.ANTHROPIC_AUTH_TOKEN ?? execFileSync("python3", ["-c", "import yaml; from pathlib import Path; print(yaml.safe_load(Path('/home/leo/.cli-proxy-api/config.yaml').read_text())['api-keys'][0])"], { encoding: "utf8" }).trim();
}

async function withLock<T>(work: () => Promise<T>): Promise<T> {
  const path = join(campaignPaths(REPO, campaign ?? "").dir, ".v3.lock");
  const lock = await acquireLock(path);
  try {
    return await work();
  } finally {
    await lock.close();
    await unlink(path);
  }
}

async function liveDeps(paid: boolean): Promise<{ deps: Deps; close: () => Promise<void> }> {
  if (paid) {
    process.loadEnvFile(ENV_FILE);
    const missing = (only ?? (await campaignProviders(REPO, campaign ?? ""))).flatMap((p) => missingEnv(p).map((name) => `${p}: ${name}`));
    if (missing.length) throw new Error(`missing provider settings in ${ENV_FILE}: ${missing.join(", ")}`);
  }
  // Harness egress: HTTPS_PROXY/HTTP_PROXY when set (src/v3/proxy.ts); refuses a setup where fetch would go direct.
  const egress = egressFromEnv(process.env);
  const token = modelToken();
  const backend = await modelBackend(token);
  out({ egress: egress.kind, modelBackend: backend });
  const browser = await launchBrowser([], egress);
  const controller = new AbortController();
  // The first Ctrl-C stops after the attempt in flight; that window stays open and is excluded as interrupted.
  process.once("SIGINT", () => {
    process.stderr.write("stopping: the open window will be excluded as window-interrupted\n");
    controller.abort();
  });
  const adapters: Partial<Record<V3ProviderId, Adapter>> = paid ? Object.fromEntries(V3_PROVIDERS.map((p) => [p, registry[p]])) : {};
  return {
    deps: { repo: REPO, client: values.client, pages: browserPages(browser), transport: liveTransport, model: { baseUrl: MODEL_BASE_URL, token }, modelBackend: backend, adapters, clock: realClock, signal: controller.signal, only, report: out },
    close: () => browser.close(),
  };
}

async function report(): Promise<void> {
  const phase = values.phase === "pilot" ? "pilot" : "core";
  const deps: Deps = { repo: REPO, client: values.client, pages: { render: async () => ({ kind: "unavailable", why: "offline" }), plainGet: async () => ({ kind: "unavailable", why: "offline" }) }, transport: async () => { throw new Error("report is offline"); }, model: {}, adapters: {}, clock: realClock };
  const rows = await buildRows({ deps, campaign: campaign ?? "", phase });
  const ids = runIds(campaign ?? "");
  const runId = phase === "core" ? ids.core : ids.pilot;
  let envFile: string | undefined;
  try {
    envFile = await readFile(ENV_FILE, "utf8");
  } catch {
    envFile = undefined;
  }
  // No configured credential may appear anywhere under the public results directory.
  const credentials = configuredCredentials({ env: process.env, envFile });
  const dirs = [join(REPO, "results", "campaign-v3"), ...(await readdir(join(REPO, "results"))).filter((n) => n.startsWith(V3_RUN_PREFIX) || n === WALLET_DIR).map((n) => join(REPO, "results", n))];
  const leaks = (await Promise.all(dirs.map((dir) => findLeaks({ dir, credentials })))).flat();
  if (leaks.length) throw new Error(`credential found in public results: ${[...new Set(leaks.map((l) => l.file))].join(", ")}`);
  const rowsPath = join(REPO, "results", runId, "v3-rows.json");
  await writeFile(rowsPath, `${JSON.stringify(rows, null, 2)}\n`);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", join(REPO, "measure/v3-cli.ts"), "--rows", rowsPath, "--out", join(REPO, "results", runId, "report")], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`measure/v3-cli.ts exited ${r.status}`);
  out({ rows: rowsPath, report: join("results", runId, "report", "REPORT-v3.md") });
}

async function main(cmd: Command): Promise<void> {
  switch (cmd) {
    case "freeze": {
      const inputs = values.inputs ?? "v3.2";
      if (inputs !== "v3.2" && inputs !== "v3.3") throw new Error(`--inputs is v3.2 or v3.3: ${inputs}`);
      const f = await freeze({ repo: REPO, campaign: campaign ?? "", from: values.from, inputs });
      out({ manifest: f.paths.manifest, manifestSha256: f.manifestSha256, core: { tasks: f.manifest.core.tasks, bySource: f.manifest.core.bySource, byLabel: f.manifest.core.byLabel, skipped: f.manifest.core.skipped }, pilot: f.manifest.pilot.taskIds });
      return;
    }
    case "fidelity": {
      // Free: reads two control rounds already on disk. The backend is the one that graded this campaign's controls.
      const against = values.against;
      if (!against) throw new Error("fidelity needs --against <posted campaign>");
      const ids = runIds(campaign ?? "");
      const backends = await Promise.all(ids.controls.map(async (r) => {
        try {
          const m: unknown = JSON.parse(await readFile(join(REPO, "results", r, "manifest.json"), "utf8"));
          return typeof m === "object" && m !== null && "modelBackend" in m && typeof m.modelBackend === "string" ? m.modelBackend : UPSTREAM_MODEL_BACKEND;
        } catch {
          return null;
        }
      }));
      const ran = [...new Set(backends.filter((b) => b !== null))];
      if (ran.length !== 1) throw new Error(`the control rounds of ${campaign} were graded through ${ran.length ? ran.join(" and ") : "no recorded backend"}; expected one`);
      const f = await fidelityGate({ repo: REPO, campaign: campaign ?? "", against, modelBackend: ran[0] ?? UPSTREAM_MODEL_BACKEND });
      await writeFile(fidelityFile(campaignPaths(REPO, campaign ?? "").dir), `${JSON.stringify(f, null, 2)}\n`);
      out(f);
      return;
    }
    case "keys": {
      // Free: official key APIs only, no provider and no model. Writes the run-day drift log.
      egressFromEnv(process.env);
      const r = await refreshKeys({ deps: { repo: REPO, client: values.client, pages: { render: async () => ({ kind: "unavailable", why: "not used" }), plainGet: async () => ({ kind: "unavailable", why: "not used" }) }, transport: liveTransport, model: {}, adapters: {}, clock: realClock }, campaign: campaign ?? "" });
      out({ keyRefresh: r.path, tasks: r.tasks, fetched: r.fetched, drifted: r.drifted });
      return;
    }
    case "pilot":
    case "controls":
    case "run": {
      await withLock(async () => {
        const live = await liveDeps(cmd !== "controls");
        try {
          if (cmd === "pilot") out(await runPilot({ deps: live.deps, campaign: campaign ?? "", repairTaskIds: values.repair?.split(",") }).then((r) => ({ runId: r.runId, outcomes: r.outcomes.size })));
          else if (cmd === "controls") out(await runControls({ deps: live.deps, campaign: campaign ?? "" }).then((r) => ({ final: r.final, rounds: r.rounds.map((x) => ({ runId: x.runId, gates: x.gates })) })));
          else out(await runCore({ deps: live.deps, campaign: campaign ?? "" }).then((r) => ({ runId: r.runId, outcomes: r.outcomes.size })));
        } finally {
          await live.close();
        }
      });
      return;
    }
    case "report":
      await report();
      return;
    default: {
      const _exhaustive: never = cmd;
      return _exhaustive;
    }
  }
}

await main(command);
