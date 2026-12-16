// The v3 scrape set: a frozen campaign's provider-eligible core. For each task the key is fetched from its official
// source at call time (src/v3/oracle.ts), because these pages change, and then the harness makes the raw call a task
// window makes (src/v3/session.ts) and grades it with the window's raw check. No reference render and no agent run.
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Adapter } from "../core/types.ts";
import { V3_RAW_RULES } from "../raw/index.ts";
import { Storage } from "../run/storage.ts";
import { ProviderBudgetError } from "../v3/agent.ts";
import { callTerms, memoryApiLedger, realProvider } from "../v3/attempt.ts";
import { loadFrozen, type FrozenTask } from "../v3/freeze.ts";
import { parseRecommended, recommendedPath, sameAsDefault } from "../v3/lanes.ts";
import { loadSettingsMatrix, MATRIX_PROVIDERS, matrixOf, settingsFromRow, V3_PROVIDERS, type MatrixProviderId, type V3ProviderId } from "../v3/matrix.ts";
import { API_UA } from "../v3/sources.ts";
import { Oracle, type Clock, type OracleTransport } from "../v3/oracle.ts";
import { allowedCore, driftOf } from "../v3/phases.ts";
import { providerSession, stopRegistry, type SessionCall, type StopRegistry } from "../v3/session.ts";
import { liveKey, rawCheck } from "../v3/window.ts";
import { callReason, missReason } from "./reason.ts";
import { notRun, type QuickLane, type QuickSet, type QuickTask, type TaskContext, type TaskOutcome } from "./types.ts";
import { callRecord } from "./v2.ts";

const CAMPAIGNS = "results/campaign-v3";
/** The oracle's own User-Agent names the upstream maintainer. A check run by anyone else must not send it. */
export const QUICK_UA = "webdatabench-quick/1.0 (+https://webdatabench.org)";
export const quickTransport = (transport: OracleTransport): OracleTransport => (request) =>
  transport({ ...request, headers: Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k, v === API_UA ? QUICK_UA : v])) });

const isMatrixProvider = (id: string): id is MatrixProviderId => MATRIX_PROVIDERS.some((p) => p === id);
const isV3Provider = (id: string): id is V3ProviderId => V3_PROVIDERS.some((p) => p === id);

/**
 * The newest frozen campaign that has not been superseded, whose controls let providers run, and that
 * was frozen on its own. A campaign derived from another one (`derivedFrom` in its freeze manifest), such as a later run of one provider or a
 * rerun, can hold a smaller core after its own controls, so it is never the default task set.
 */
export async function latestCampaign(repo: string): Promise<string> {
  const dir = join(repo, CAMPAIGNS);
  const candidates = (await readdir(dir, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "freeze-manifest.json")) && existsSync(join(dir, d.name, "controls-verdict.json")) && !existsSync(join(dir, d.name, "SUPERSEDED.md")))
    .map((d) => d.name);
  const found: string[] = [];
  for (const name of candidates) {
    const manifest = JSON.parse(await readFile(join(dir, name, "freeze-manifest.json"), "utf8")) as { derivedFrom?: unknown };
    if (manifest.derivedFrom == null) found.push(name);
  }
  found.sort();
  const last = found.at(-1);
  if (!last) throw new Error(`${CAMPAIGNS} holds no frozen campaign with a controls verdict`);
  return last;
}

/**
 * The settings matrix that freezes `provider`'s row for `campaign`: the campaign's own, or, for a provider
 * added later, the one of the newest campaign derived from it. The tasks stay the campaign's either way.
 */
async function matrixFor(repo: string, campaign: string, own: string, provider: MatrixProviderId): Promise<{ readonly path: string; readonly from: string | null } | null> {
  const has = async (path: string) => Boolean((await loadSettingsMatrix(pathToFileURL(join(repo, path)))).rows[provider]);
  if (await has(own)) return { path: own, from: null };
  const dir = join(repo, CAMPAIGNS);
  const names = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "freeze-manifest.json")) && !existsSync(join(dir, d.name, "SUPERSEDED.md"))).map((d) => d.name).sort().reverse();
  for (const name of names) {
    const manifest = JSON.parse(await readFile(join(dir, name, "freeze-manifest.json"), "utf8")) as { derivedFrom?: { campaign?: string } };
    if (manifest.derivedFrom?.campaign !== campaign) continue;
    const path = matrixOf((await loadFrozen({ repo, campaign: name, implementation: "may-differ" })).manifest);
    if (await has(path)) return { path, from: name };
  }
  return null;
}

export type V3Env = {
  readonly repo: string;
  readonly campaign: string;
  readonly adapter: Adapter;
  readonly lane: QuickLane;
  /** `<out>/private`: the session's call log, the oracle's records and every stored body stay under it. */
  readonly privateRoot: string;
  readonly transport: OracleTransport;
  readonly clock?: Clock;
  readonly oracleIntervalMs?: ConstructorParameters<typeof Oracle>[0]["intervalMs"];
  readonly oracleRetryMs?: number;
};

async function checkV3({ frozen, oracle, storage, adapter, lane, terms, stopped, ctx }: { frozen: FrozenTask; oracle: Oracle; storage: Storage; adapter: Adapter; lane: QuickLane; terms: ReturnType<typeof callTerms>; stopped: StopRegistry; ctx: TaskContext }): Promise<TaskOutcome> {
  const taskId = frozen.task.id;
  const fetched = await oracle.fetch({ source: frozen.source, entityId: frozen.entityId, keyNames: frozen.keyNames, context: { windowId: "quick-check", taskId, phase: "open" } });
  if (fetched.kind === "failed") {
    const ours = fetched.reason === "timeout" || fetched.reason === "network";
    return { verdict: ours ? "lost" : "no-key", reason: `oracle-${fetched.reason}`, keySource: "live-oracle", keyMoved: null, call: null };
  }
  const key = { keySource: "live-oracle", keyMoved: driftOf(frozen.screeningKey, fetched.key).length > 0 } as const;
  const graded = liveKey(frozen, fetched.key);
  const base = { taskId, provider: adapter.id, lane: lane === "recommended" ? "tuned" : "default", mode: "raw", client: "quick-check", track: "scrape", family: frozen.task.family, site: frozen.task.site, cohort: adapter.cohort };
  const session = providerSession({ storage, adapter, ledger: memoryApiLedger({ capUsd: Number.POSITIVE_INFINITY }), settings: terms.settings, maxCallUsd: terms.maxCallUsd, base, windowId: "quick-check", provider: adapter.id, stopped, signal: ctx.signal });
  let call: SessionCall | null = null;
  try {
    call = await session.call({ url: frozen.task.pageUrl, signal: ctx.signal, caller: { kind: "raw" }, attemptStartedAt: new Date().toISOString() });
  } catch (error) {
    if (!(error instanceof ProviderBudgetError)) throw error;
  }
  await session.settled();
  // The session stops a provider for the rest of the run after a billing or quota refusal, as a campaign does.
  if (!call) return { ...key, verdict: "n/a", reason: "not-sent-after-billing-refusal", call: null };
  const record = callRecord(call.outcome, { sha256: call.responseHash, path: join("private", call.privatePath) });
  const raw = rawCheck(call, graded);
  if (call.outcome.kind === "error") return call.outcome.error === "network" ? { ...key, verdict: "lost", reason: "error-network", call: record } : { ...key, verdict: "miss", reason: callReason(call.outcome), call: record };
  if (raw.kind === "no-response") return { ...key, verdict: "miss", reason: "error-other", call: record };
  if (raw.applicability === "n/a") return { ...key, verdict: "n/a", reason: "script-cannot-decide", call: record };
  if (raw.fields.every((f) => f.pass)) return { ...key, verdict: "pass", reason: null, call: record };
  return { ...key, verdict: "miss", reason: missReason({ expected: graded, input: null, data: call.outcome.data, rules: V3_RAW_RULES }), call: record };
}

export async function v3Set({ repo, campaign, adapter, lane, privateRoot, transport, clock, oracleIntervalMs, oracleRetryMs }: V3Env): Promise<QuickSet> {
  const id = "v3-scrape";
  if (!adapter.scrape) return notRun(id, `the ${adapter.id} adapter has no scrape call`);
  const frozen = await loadFrozen({ repo, campaign, implementation: "may-differ" });
  const provider = adapter.id;
  const own = matrixOf(frozen.manifest);
  const used = isMatrixProvider(provider) ? await matrixFor(repo, campaign, own, provider) : null;
  const matrix = await loadSettingsMatrix(pathToFileURL(join(repo, used?.path ?? own)));
  const row = isMatrixProvider(provider) ? matrix.rows[provider] : undefined;
  if (!used || !row) return notRun(id, `the settings matrix (${own}) has no row for ${provider}, and no later campaign adds one; v3 sends only the settings a row freezes`);
  let terms: ReturnType<typeof callTerms> = { maxCallUsd: row.maxCallUsd.usd, settings: settingsFromRow(row) };
  if (lane === "recommended") {
    if (!isV3Provider(provider) || !existsSync(join(repo, recommendedPath(provider)))) return notRun(id, `no recommended lane for ${provider}: providers/v3-recommended/${provider}.json is missing`);
    const recommended = parseRecommended(await readFile(join(repo, recommendedPath(provider)), "utf8"), provider, matrix);
    if (sameAsDefault(recommended)) return notRun(id, `${provider}'s recommended lane sends the default request, so it is not run again`);
    terms = callTerms(realProvider({ matrix, id: provider, adapter, recommended }));
  }
  const core = existsSync(join(frozen.paths.dir, "controls-verdict.json")) ? (await allowedCore(frozen.paths.dir)).core : frozen.core;
  const storage = new Storage(privateRoot, "v3-scrape");
  await storage.init();
  const oracle = new Oracle({ storage, transport: quickTransport(transport), clock, intervalMs: oracleIntervalMs, retryMs: oracleRetryMs });
  const stopped = stopRegistry();
  const tasks = [...core]
    .sort((a, b) => (a.task.id < b.task.id ? -1 : 1))
    .map((f): QuickTask => ({ id: f.task.id, family: f.task.family, run: (ctx) => checkV3({ frozen: f, oracle, storage, adapter, lane, terms, stopped, ctx }) }));
  return { id, status: "ready", tasks, serial: false, notes: [`Campaign ${campaign}'s frozen core; each key fetched from its official source right before the call. No reference render: a page that lags its API reads as a miss here.`, ...(used.from ? [`${provider}'s settings row was frozen later, by campaign ${used.from}.`] : [])] };
}
