// `npm run quick`: how one provider does on the benchmark's tasks, in minutes and with no model. For each task it makes
// the provider call a campaign would make first, checks the response by script against the key, and writes one row.
// "Answer in response" is an upper bound on what an agent can score from that response; it is a diagnostic to measure
// a fix with before a campaign, never a campaign result. See README.md, "Check your adapter in minutes".
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { Adapter, Track } from "../core/types.ts";
import type { ProbeProvider } from "../probes/providers.ts";
import type { Fetch } from "../probes/run.ts";
import { Gate } from "../run/limits.ts";
import type { Clock, Oracle, OracleTransport } from "../v3/oracle.ts";
import { egressFromEnv } from "../v3/proxy.ts";
import { assertQuickOutput, QUICK_KIND, QUICK_MARKER, QUICK_NOTICE } from "./label.ts";
import { isQuickProbe, probesSet, QUICK_PROBES, quickProbeCampaign, type QuickProbe } from "./probes.ts";
import { compare, summarize, table, verdictLines, type SetStatus } from "./report.ts";
import { PRIVATE_DIR, privateStore, readRows, runSet, writeRows, type RunState } from "./run.ts";
import { notRun, QUICK_LANES, SET_IDS, type QuickLane, type QuickRow, type QuickSet, type SetId } from "./types.ts";
import { isV2Set, V2_TRACKS, v2Set, type RefreshedKeys } from "./v2.ts";
import { latestCampaign, v3Set } from "./v3.ts";

export const EXIT = { ok: 0, refused: 1, usage: 2, void: 3, spend: 4, interrupted: 130 } as const;
export const DEFAULT_MAX_USD = 2;

export const USAGE = `usage: npm run quick -- --provider <id> [options]

  --sets a,b            ${SET_IDS.join(", ")} (default: all)
  --lane <lane>         default or recommended (default: default)
  --out DIR             where rows and the summary go (default: tmp/quick/<provider>-<UTC time>); never under results/ or site/
  --compare OLD_DIR     also print what changed since an earlier run, task by task
  --refresh-keys        resolve the v2 keys again from their official sources, through the proxy, instead of the frozen ones
  --report              make no call; rebuild the summary and the table from the rows already in --out
  --max-usd N           stop dispatching once spend passes N dollars (default: ${DEFAULT_MAX_USD})
  --concurrency N       calls in flight at once (default: providers/quick-limits.json)
  --per-second N        calls started per second (default: providers/quick-limits.json)
  --limit N             only the first N tasks of each set, for a smoke run
  --v3-campaign ID      the frozen v3 campaign whose core is used (default: the newest one in results/campaign-v3)
  --probes a,b          ${QUICK_PROBES.join(", ")} (default: all four)
  --probe-campaign ID   the seed campaign of the probe pages, a date and a letter (default: today and q)

${QUICK_NOTICE}
`;

const limitSchema = z.object({ concurrency: z.number().int().positive(), perSecond: z.number().positive(), burst: z.number().int().positive(), source: z.string().min(1) });
const limitsSchema = z.object({ note: z.string(), default: limitSchema, providers: z.record(z.string(), limitSchema) });
export const LIMITS_FILE = "providers/quick-limits.json";
export async function pacingOf(repo: string, provider: string): Promise<z.infer<typeof limitSchema>> {
  const limits = limitsSchema.parse(JSON.parse(await readFile(join(repo, LIMITS_FILE), "utf8")));
  return limits.providers[provider] ?? limits.default;
}

/** What one folder's rows were made with. A later run on the same folder must match it, or it would mix two measurements. */
const identitySchema = z.object({ provider: z.string(), lane: z.enum(QUICK_LANES), keys: z.enum(["frozen", "refreshed"]), v3Campaign: z.string(), probeCampaign: z.string() });
/** The marker also keeps what each set took and said, so a later invocation on the folder reports every set. */
const markerSchema = z.object({ kind: z.literal(QUICK_KIND), notice: z.string(), identity: identitySchema, wallMs: z.partialRecord(z.enum(SET_IDS), z.number()), notes: z.partialRecord(z.enum(SET_IDS), z.array(z.string())) });
type Marker = z.infer<typeof markerSchema>;

async function readMarker(out: string): Promise<Marker | null> {
  try {
    return markerSchema.parse(JSON.parse(await readFile(join(out, QUICK_MARKER), "utf8")));
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return null;
    throw e;
  }
}

export type Deps = {
  readonly repo: string;
  readonly env: NodeJS.ProcessEnv;
  readonly adapters: Readonly<Record<string, Adapter>>;
  /** Names of the settings a provider's adapter needs and the environment lacks. */
  readonly missingEnv: (provider: string) => readonly string[];
  readonly probeProviders: Readonly<Record<string, ProbeProvider>>;
  readonly transport: OracleTransport;
  readonly refreshKeys: (args: { repo: string; tracks: readonly Track[]; privateRoot: string; report?: (line: string) => void }) => Promise<RefreshedKeys>;
  readonly now: () => Date;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly signal?: AbortSignal;
  readonly clock?: Clock;
  readonly oracleIntervalMs?: ConstructorParameters<typeof Oracle>[0]["intervalMs"];
  readonly oracleRetryMs?: number;
  readonly probeFetch?: Fetch;
  readonly gate?: Gate;
};

class UsageError extends Error {}
const list = <T extends string>(value: string | undefined, known: readonly T[], what: string): T[] => {
  if (value === undefined) return [...known];
  const asked = value.split(",").map((s) => s.trim()).filter(Boolean);
  const bad = asked.filter((a) => !known.some((k) => k === a));
  if (bad.length || !asked.length) throw new UsageError(`unknown ${what}: ${bad.join(", ") || "(none)"}. Known: ${known.join(", ")}`);
  return known.filter((k) => asked.includes(k));
};
const positive = (value: string | undefined, name: string): number | null => {
  if (value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError(`${name} must be a positive number`);
  return n;
};

function options(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        provider: { type: "string" }, sets: { type: "string" }, lane: { type: "string", default: "default" }, out: { type: "string" }, compare: { type: "string" },
        "refresh-keys": { type: "boolean", default: false }, report: { type: "boolean", default: false }, "max-usd": { type: "string" }, concurrency: { type: "string" },
        "per-second": { type: "string" }, limit: { type: "string" }, "v3-campaign": { type: "string" }, probes: { type: "string" }, "probe-campaign": { type: "string" }, help: { type: "boolean", default: false },
      },
    }).values;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

export async function quick(argv: readonly string[], deps: Deps): Promise<number> {
  try {
    return await run(argv, deps);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    deps.stderr(`${error.message}\n\n${USAGE}`);
    return EXIT.usage;
  }
}

async function run(argv: readonly string[], deps: Deps): Promise<number> {
  const values = options(argv);
  if (values.help) {
    deps.stdout(USAGE);
    return EXIT.ok;
  }
  const { repo } = deps;
  const out = values.out ? resolve(values.out) : null;

  if (values.report) {
    if (!out) throw new UsageError("--report needs --out, the folder of the run to report");
    const marker = await readMarker(out);
    if (!marker) throw new UsageError(`${out} holds no quick check (${QUICK_MARKER} is missing)`);
    const rows = await readRows(out);
    const ran = new Set(rows.map((r) => r.set));
    return finish({ deps, out, rows, marker, sets: SET_IDS.filter((id) => ran.has(id)).map((id) => ({ id, status: "ran", reason: null, notes: marker.notes[id] ?? [], wallMs: marker.wallMs[id] ?? null })), state: { spentUsd: 0, stoppedForSpend: false }, maxUsd: positive(values["max-usd"], "--max-usd") ?? DEFAULT_MAX_USD, compareWith: values.compare });
  }

  const provider = values.provider;
  if (!provider) throw new UsageError("--provider is required");
  const adapter = deps.adapters[provider];
  if (!adapter) throw new UsageError(`unknown provider ${provider}. Known: ${Object.keys(deps.adapters).sort().join(", ")}`);
  const lane = QUICK_LANES.find((l) => l === values.lane);
  if (!lane) throw new UsageError(`--lane must be one of ${QUICK_LANES.join(", ")}`);
  const setIds = list(values.sets, SET_IDS, "set");
  const probes = list<QuickProbe>(values.probes, QUICK_PROBES, "probe").filter(isQuickProbe);
  const maxUsd = positive(values["max-usd"], "--max-usd") ?? DEFAULT_MAX_USD;
  const limit = positive(values.limit, "--limit");
  if (limit !== null && !Number.isInteger(limit)) throw new UsageError("--limit must be a whole number");
  if (values["probe-campaign"] !== undefined && !/^\d{8}[a-z]$/.test(values["probe-campaign"])) throw new UsageError("--probe-campaign must be a date and a letter, such as 20261215q");
  const missing = deps.missingEnv(provider);
  if (missing.length) throw new UsageError(`${provider} needs ${missing.join(", ")} in the environment`);
  // Refuses a setup in which a proxy is set but fetch would go around it.
  const egress = (() => {
    try {
      return egressFromEnv(deps.env);
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
  })();

  const stamp = deps.now().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const dir = out ?? join(repo, "tmp", "quick", `${provider}-${stamp}`);
  try {
    assertQuickOutput(repo, dir);
  } catch (error) {
    deps.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT.refused;
  }
  const earlier = await readMarker(dir);
  const identity: Marker["identity"] = {
    provider,
    lane,
    keys: values["refresh-keys"] ? "refreshed" : "frozen",
    v3Campaign: values["v3-campaign"] ?? earlier?.identity.v3Campaign ?? (await latestCampaign(repo)),
    probeCampaign: values["probe-campaign"] ?? earlier?.identity.probeCampaign ?? quickProbeCampaign(deps.now()),
  };
  if (earlier && JSON.stringify(identitySchema.parse(earlier.identity)) !== JSON.stringify(identity))
    throw new UsageError(`${dir} already holds a quick check made with other settings (${JSON.stringify(earlier.identity)}); mixing them would mix two measurements. Use another --out.`);
  await mkdir(dir, { recursive: true });
  const marker: Marker = earlier ?? { kind: QUICK_KIND, notice: QUICK_NOTICE, identity, wallMs: {}, notes: {} };
  const saveMarker = () => writeFile(join(dir, QUICK_MARKER), `${JSON.stringify(marker, null, 2)}\n`);
  await saveMarker();
  const store = await privateStore(dir);
  const privateRoot = join(dir, PRIVATE_DIR);

  const needsProxy = (id: SetId) => id === "v3-scrape" || (isV2Set(id) && values["refresh-keys"]);
  const refusedForProxy = (id: SetId) => needsProxy(id) && egress.kind !== "proxy";
  const NO_PROXY = "refused: this set reads official key sources, and no proxy is set. Set HTTPS_PROXY and NODE_USE_ENV_PROXY=1; nothing is fetched from this machine directly.";

  let refreshed: RefreshedKeys | null = null;
  const refreshTracks = setIds.filter(isV2Set).filter((id) => !refusedForProxy(id)).map((id) => V2_TRACKS[id]);
  if (values["refresh-keys"] && lane === "default" && refreshTracks.length) refreshed = await deps.refreshKeys({ repo, tracks: refreshTracks, privateRoot, report: (line) => deps.stderr(`${line}\n`) });

  const pacing = await pacingOf(repo, provider);
  const gate = deps.gate ?? new Gate(positive(values.concurrency, "--concurrency") ?? pacing.concurrency, positive(values["per-second"], "--per-second") ?? pacing.perSecond, pacing.burst);
  const prior = await readRows(dir);
  const state: RunState = { spentUsd: prior.reduce((sum, r) => sum + (r.call?.usd ?? 0), 0), stoppedForSpend: false };
  const signal = deps.signal ?? new AbortController().signal;
  const statuses: SetStatus[] = [];

  for (const id of setIds) {
    let set: QuickSet;
    if (refusedForProxy(id)) set = notRun(id, NO_PROXY);
    else if (isV2Set(id)) set = await v2Set({ repo, id, adapter, lane, refreshed });
    else if (id === "v3-scrape") set = await v3Set({ repo, campaign: identity.v3Campaign, adapter, lane, privateRoot, transport: deps.transport, clock: deps.clock, oracleIntervalMs: deps.oracleIntervalMs, oracleRetryMs: deps.oracleRetryMs });
    else set = probesSet({ provider: deps.probeProviders[provider], providerId: provider, campaign: identity.probeCampaign, probes, lane, fetch: deps.probeFetch });
    if (set.status === "not-run") {
      deps.stderr(`${id}: not run. ${set.reason}\n`);
      statuses.push({ id, status: "not-run", reason: set.reason, notes: [], wallMs: null });
      continue;
    }
    deps.stderr(`${id}: ${set.tasks.length} tasks\n`);
    const result = await runSet({ set, out: dir, provider, lane, gate, maxUsd, state, prior, signal, limit, store, report: (row) => deps.stderr(`${row.verdict === "pass" ? "pass" : row.verdict.toUpperCase()} ${row.set} ${row.taskId}${row.reason ? ` ${row.reason}` : ""}\n`) });
    marker.wallMs[id] = (marker.wallMs[id] ?? 0) + result.wallMs;
    marker.notes[id] = [...set.notes];
    await saveMarker();
    statuses.push({ id, status: result.notDispatched > 0 || limit !== null ? "partial" : "ran", reason: null, notes: set.notes, wallMs: marker.wallMs[id] ?? null });
  }

  const rows = await readRows(dir);
  await writeRows(dir, rows);
  // Sets an earlier invocation ran in this folder stay in the summary.
  for (const id of SET_IDS) if (!statuses.some((s) => s.id === id) && rows.some((r) => r.set === id)) statuses.push({ id, status: "ran", reason: null, notes: marker.notes[id] ?? [], wallMs: marker.wallMs[id] ?? null });
  const code = await finish({ deps, out: dir, rows, marker, sets: statuses, state, maxUsd, compareWith: values.compare });
  if (signal.aborted) return EXIT.interrupted;
  if (code !== EXIT.ok) return code;
  // A check that checked nothing is not a pass.
  const nothingRan = rows.length === 0 && statuses.every((s) => s.status === "not-run");
  return nothingRan || statuses.some((s) => s.status === "not-run" && s.reason?.startsWith("refused")) ? EXIT.refused : EXIT.ok;
}

async function finish({ deps, out, rows, marker, sets, state, maxUsd, compareWith }: { deps: Deps; out: string; rows: readonly QuickRow[]; marker: Marker; sets: readonly SetStatus[]; state: RunState; maxUsd: number; compareWith: string | undefined }): Promise<number> {
  const summary = summarize({ rows, provider: marker.identity.provider, lane: marker.identity.lane, sets, stoppedForSpend: state.stoppedForSpend, maxUsd });
  await writeFile(join(out, "summary.json"), `${JSON.stringify({ ...summary, identity: marker.identity }, null, 2)}\n`);
  await writeFile(join(out, "verdicts.tsv"), verdictLines(rows));
  deps.stdout(table(summary));
  if (compareWith !== undefined) {
    const before = await readRows(resolve(compareWith));
    if (!before.length) throw new UsageError(`--compare ${compareWith} holds no quick-check rows`);
    deps.stdout(`\n${compare(before, rows).text}`);
  }
  deps.stdout(`\nWritten to ${out}: summary.json, rows.jsonl, verdicts.tsv, and response bodies under ${PRIVATE_DIR}/.\n`);
  if (summary.void) return EXIT.void;
  return summary.stoppedForSpend ? EXIT.spend : EXIT.ok;
}
