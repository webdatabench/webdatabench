// The v3 campaign phases on a frozen campaign: the dev pilot (and its one repair rerun), both controls with the
// preregistered repair round, the core run, and the rows the report reads. Dependencies (page access, oracle
// transport, adapters, model) are injected, so every phase runs on fakes in tests and on the live services in the CLI.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { Adapter } from "../core/types.ts";
import type { Gate } from "../run/limits.ts";
import { Storage } from "../run/storage.ts";
import { realProvider, subjectLabel, V3_CONTROLS, type V3Control } from "./attempt.ts";
import { ledgerFor, parseMeasuredAt, parseNotRun, parseWorksheet, planProviders, type Phase, type ProviderPlan } from "./budget.ts";
import { heldProviders, outcomeOf, readWindows, runPhase, unitKey, V3_RUN_PROTOCOL, type Unit, type UnitOutcome } from "./campaign.ts";
import { controlVerdict, decide, type ControlsDecision, type ControlVerdict } from "./controls.ts";
import { drawReplacements, frozenTasksSchema, hasRecommendedLane, keyFieldSchema, loadFrozen, MIN_CORE, parseCandidates, worksheetOf, type FreezeManifest, type FrozenTask } from "./freeze.ts";
import { loadRecommended, V3_LANES } from "./lanes.ts";
import type { KeyField } from "./match.ts";
import { loadSettingsMatrix, MATRIX_PROVIDERS, matrixOf, settingsNotes, V3_PROVIDERS, type MatrixProviderId, type V3ProviderId } from "./matrix.ts";
import { fidelitySchema, UPSTREAM_MODEL_BACKEND } from "./fidelity.ts";
import { Oracle, type Clock, type OracleTransport } from "./oracle.ts";
import type { PageAccess } from "./pages.ts";
import { POOL_SOURCES } from "./pool.ts";
import { parseV3RunId, V3_AGENT_SEEDS, type V3RunId } from "./profile.ts";
import { refusalRecord } from "./session.ts";
import type { SubjectProvider } from "./window.ts";
import { rawCheckSchema, type NotRanked, type V3Rows } from "../../measure/v3.ts";

export type Deps = {
  readonly repo: string;
  readonly client: string;
  readonly pages: PageAccess;
  readonly transport: OracleTransport;
  readonly model: { readonly baseUrl?: string; readonly token?: string; readonly gate?: Gate };
  readonly adapters: Partial<Readonly<Record<V3ProviderId, Adapter>>>;
  readonly clock: Clock;
  readonly seed?: string;
  readonly oracleIntervalMs?: ConstructorParameters<typeof Oracle>[0]["intervalMs"];
  readonly oracleRetryMs?: number;
  readonly renderRetryMs?: number;
  readonly signal?: AbortSignal;
  readonly only?: readonly V3ProviderId[];
  readonly report?: (line: object) => void;
  /** How the agent model is reached (the model endpoint's `backend`), recorded in every run manifest. */
  readonly modelBackend?: string;
};

export const runIds = (campaign: string) => ({
  pilot: parseV3RunId(`wb-v3-${campaign}-pilot`),
  pilotRepair: parseV3RunId(`wb-v3-${campaign}-pilot-repair`),
  controls: [parseV3RunId(`wb-v3-${campaign}-controls-r0`), parseV3RunId(`wb-v3-${campaign}-controls-r1`)] as const,
  core: parseV3RunId(`wb-v3-${campaign}-core`),
});

const results = (deps: Deps) => join(deps.repo, "results");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function env(deps: Deps, seed: string, seeds?: number) {
  return {
    ...(seeds === undefined ? {} : { seeds }),
    model: deps.model,
    pages: deps.pages,
    clock: deps.clock,
    seed,
    renderRetryMs: deps.renderRetryMs,
    signal: deps.signal,
    oracle: (storage: Storage) => new Oracle({ storage, transport: deps.transport, clock: deps.clock, intervalMs: deps.oracleIntervalMs, retryMs: deps.oracleRetryMs }),
  };
}

/** Which providers run the phase, decided from the worksheet, the matrix and the signed ledger before any call. */
async function providersFor(deps: Deps, runId: V3RunId, phase: Phase, manifest: FreezeManifest): Promise<{ readonly plans: readonly ProviderPlan[]; readonly subjects: readonly SubjectProvider[] }> {
  // A resumed run keeps the roster it started with, in its order: the wallet can have moved since, and the per-call
  // reservations enforce it at dispatch, so a provider admitted at the start is never dropped (which would change the
  // run). An explicit selection must name exactly that roster.
  const saved = await readRunManifest(new Storage(results(deps), runId));
  const savedLabels = saved ? savedSubjects(saved) : null;
  const roster = savedLabels ? [...new Set(savedLabels.map((l) => l.split("@")[0] ?? l))] : null;
  if (roster && roster.some((p) => !isV3Provider(p))) throw new Error(`run ${runId} names a provider this code doesn't run; use a new run ID`);
  if (roster && deps.only && [...deps.only].sort().join(",") !== [...roster].sort().join(",")) throw new Error(`run ${runId} was started with other units (providers ${roster.join(", ")}); resume it with the same providers or use a new run ID`);
  const worksheetText = await readFile(join(deps.repo, worksheetOf(manifest)), "utf8");
  const worksheet = parseWorksheet(worksheetText);
  const matrix = await loadSettingsMatrix(pathToFileURL(join(deps.repo, matrixOf(manifest))));
  // Campaigns frozen with the recommended-lane configs run both lanes; earlier ones run the default lane only.
  const recommended = hasRecommendedLane(manifest) ? await loadRecommended(deps.repo, matrix, manifest.inputs) : undefined;
  const plans = await planProviders({ root: results(deps), runId, phase, worksheet, matrix, only: (roster?.filter(isV3Provider)) ?? deps.only, recommended, since: parseMeasuredAt(worksheetText), admitted: roster !== null });
  const subjects = plans.flatMap((plan): SubjectProvider[] => {
    if (plan.kind !== "run") return [];
    const adapter = deps.adapters[plan.provider];
    if (!adapter) throw new Error(`no adapter for ${plan.provider}`);
    return plan.lanes.map((l) => ({ provider: realProvider({ matrix, id: plan.provider, adapter, recommended: l.recommended }), ledger: ledgerFor({ root: results(deps), plan, lane: l.lane }) }));
  });
  if (subjects.length === 0) throw new Error("no provider can fund this phase");
  if (savedLabels && subjects.map((s) => subjectLabel(s.provider)).join(",") !== savedLabels.join(",")) throw new Error(`run ${runId} was started with other units (${savedLabels.join(", ")}); use a new run ID`);
  return { plans, subjects };
}

/** Agent runs per provider and lane: V3_AGENT_SEEDS for campaigns frozen with v3.1's inputs, one before. */
const seedsFor = (manifest: FreezeManifest) => (hasRecommendedLane(manifest) ? V3_AGENT_SEEDS : undefined);

const providerUnits = (tasks: readonly FrozenTask[], providers: readonly SubjectProvider[]): Unit[] => tasks.map((frozen) => ({ frozen, subject: { kind: "providers", providers } }));
const controlUnits = (tasks: readonly FrozenTask[]): Unit[] => tasks.flatMap((frozen) => V3_CONTROLS.map((control): Unit => ({ frozen, subject: { kind: "control", control } })));

/** The dev pilot on every eligible provider, or its one repair rerun of at most 10 pilot tasks. */
export async function runPilot({ deps, campaign, repairTaskIds }: { deps: Deps; campaign: string; repairTaskIds?: readonly string[] }) {
  const frozen = await loadFrozen({ repo: deps.repo, campaign, implementation: "may-differ" });
  const ids = runIds(campaign);
  const repair = repairTaskIds !== undefined;
  const tasks = repair ? frozen.pilot.filter((t) => repairTaskIds.includes(t.task.id)) : frozen.pilot;
  if (repair && (tasks.length !== repairTaskIds.length || tasks.length === 0 || tasks.length > 10)) throw new Error("a repair rerun names 1 to 10 distinct pilot task ids");
  const runId = repair ? ids.pilotRepair : ids.pilot;
  const phase: Phase = repair ? { kind: "pilot-repair", tasks: tasks.length } : { kind: "pilot", tasks: tasks.length };
  const { plans, subjects } = await providersFor(deps, runId, phase, frozen.manifest);
  deps.report?.({ runId, phase: phase.kind, providers: plans });
  const out = await runPhase({ root: results(deps), runId, campaign, phase: phase.kind, freezeManifestSha256: frozen.manifestSha256, implementationSha256: frozen.implementation.current, client: deps.client, units: providerUnits(tasks, subjects), env: env(deps, frozen.manifest.seed, seedsFor(frozen.manifest)), budget: plans, report: deps.report, modelBackend: deps.modelBackend });
  return { runId, plans, ...out };
}

const verdictFile = (dir: string) => join(dir, "controls-verdict.json");
const exists = async (path: string) => {
  try {
    await readFile(path);
    return true;
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return false;
    throw e;
  }
};
const repairFile = (dir: string) => join(dir, "core-tasks-repair1.json");

const decisionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("providers-may-run"), round: z.union([z.literal(0), z.literal(1)]), core: z.array(z.string()) }),
  z.object({ kind: z.literal("repair"), drops: z.array(z.object({ taskId: z.string(), reason: z.string() })) }),
  z.object({ kind: z.literal("feasibility-only"), round: z.union([z.literal(0), z.literal(1)]), reason: z.string() }),
]) satisfies z.ZodType<ControlsDecision>;
const verdictFileSchema = z.object({ final: decisionSchema, coreFile: z.string(), coreSha256: z.string() }).passthrough();

/** Writes a frozen artifact once; a rerun must produce the same bytes. */
async function writeOnce(path: string, body: string): Promise<void> {
  try {
    await writeFile(path, body, { flag: "wx" });
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "EEXIST")) throw e;
    if ((await readFile(path, "utf8")) !== body) throw new Error(`${path} exists with other content`);
  }
}

/**
 * Both controls on the frozen core, each in its own windows. If a gate fails, the preregistered repair round: drops
 * with reasons, replacements from the frozen pool by the same seed, both controls rerun on the whole repaired core.
 */
/**
 * A derived campaign reruns its source's tasks and never draws replacements: a round that needs a repair stops
 * providers. A passing round may still leave out tasks whose control windows were excluded (page lag, an oracle
 * outage); those stay listed in the verdict, and comparisons with the source use the tasks both ran.
 */
export function unrepaired(decision: ControlsDecision, source: string): ControlsDecision {
  return decision.kind === "repair" ? { kind: "feasibility-only", round: 0, reason: `this campaign reruns campaign ${source}'s tasks, so a failed control round is not repaired` } : decision;
}

export async function runControls({ deps, campaign }: { deps: Deps; campaign: string }) {
  const frozen = await loadFrozen({ repo: deps.repo, campaign, implementation: "must-match" });
  if (!frozen.manifest.minimumCoreGate.pass) throw new Error(`minimum core gate failed at the draw: fewer than ${MIN_CORE} tasks`);
  const ids = runIds(campaign);
  const round = async (r: 0 | 1, core: readonly FrozenTask[]) => {
    const out = await runPhase({ root: results(deps), runId: ids.controls[r], campaign, phase: `controls-r${r}`, freezeManifestSha256: frozen.manifestSha256, implementationSha256: frozen.implementation.current, client: deps.client, units: controlUnits(core), env: env(deps, frozen.manifest.seed), budget: null, report: deps.report, modelBackend: deps.modelBackend });
    const verdict = controlVerdict({ core, outcomes: out.outcomes });
    return { runId: ids.controls[r], verdict, decision: decide({ round: r, verdict }) };
  };
  const rounds: { runId: string; verdict: ControlVerdict; decision: ControlsDecision }[] = [];
  const r0 = await round(0, frozen.core);
  rounds.push(r0);
  let coreFile = "core-tasks.json";
  let coreBody = await readFile(frozen.paths.core, "utf8");
  const source = frozen.manifest.derivedFrom?.campaign;
  if (r0.decision.kind === "repair" && source === undefined) {
    const dropIds = new Set(r0.decision.drops.map((d) => d.taskId));
    const dropped = frozen.core.filter((t) => dropIds.has(t.task.id));
    const rows = parseCandidates(await readFile(join(deps.repo, "results/campaign-v3/candidates.jsonl"), "utf8"));
    const split = z.object({ sources: z.record(z.string(), z.object({ includedInCorePool: z.boolean() })) }).parse(JSON.parse(await readFile(join(deps.repo, "results/campaign-v3/split.json"), "utf8")));
    const includedSources = new Set(POOL_SOURCES.filter((s) => split.sources[s]?.includedInCorePool === true));
    const used = new Set(frozen.core.map((t) => `${t.source}:${t.entityId}`));
    const { replacements } = drawReplacements({ seed: frozen.manifest.seed, rows, includedSources, used, dropped });
    const added = replacements.flatMap((r) => (r.replacement ? [r.replacement] : []));
    const repaired = [...frozen.core.filter((t) => !dropIds.has(t.task.id)), ...added];
    coreFile = "core-tasks-repair1.json";
    coreBody = `${JSON.stringify(repaired, null, 2)}\n`;
    await writeOnce(repairFile(frozen.paths.dir), coreBody);
    deps.report?.({ repair: { drops: r0.decision.drops, replacements: replacements.map((r) => ({ dropped: r.dropped, replacement: r.replacement?.task.id ?? null })) } });
    rounds.push(await round(1, repaired));
  }
  const final = source === undefined ? (rounds.at(-1)?.decision ?? r0.decision) : unrepaired(r0.decision, source);
  const summary = { campaign, final, coreFile, coreSha256: sha(coreBody), rounds: rounds.map((r) => ({ runId: r.runId, decision: r.decision, gates: r.verdict.gates, ownDenominators: r.verdict.ownDenominators, ineligible: r.verdict.ineligible, minimumCore: r.verdict.minimumCore, tasks: r.verdict.tasks })) };
  await writeFile(verdictFile(frozen.paths.dir), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

/**
 * The provider-eligible core the controls allowed, in its frozen order, and the whole core of the control round that
 * decided (`controlCore`), which includes the tasks dropped for lacking a valid result from both controls.
 */
export async function allowedCore(dir: string) {
  const verdict = verdictFileSchema.parse(JSON.parse(await readFile(verdictFile(dir), "utf8")));
  if (verdict.final.kind !== "providers-may-run") throw new Error(`controls do not allow provider core calls: ${verdict.final.kind === "feasibility-only" ? verdict.final.reason : "repair pending"}`);
  const body = await readFile(join(dir, verdict.coreFile), "utf8");
  if (sha(body) !== verdict.coreSha256) throw new Error(`${verdict.coreFile} changed since the controls ran`);
  const allowed = new Set(verdict.final.core);
  const controlCore = frozenTasksSchema.parse(JSON.parse(body));
  const core = controlCore.filter((t) => allowed.has(t.task.id));
  if (core.length < MIN_CORE) throw new Error(`minimum core gate: ${core.length} tasks, fewer than ${MIN_CORE}`);
  return { core, controlCore, round: verdict.final.round };
}

export const fidelityFile = (dir: string) => join(dir, "fidelity.json");

/**
 * The model-endpoint fidelity gate for a core run. A run whose model is reached another way than the posted campaigns'
 * (a recorded backend other than UPSTREAM_MODEL_BACKEND) needs the campaign's fidelity.json, written by the
 * `fidelity` command for that same backend, with `pass: true`; otherwise no provider core call is made. The record
 * goes in the core run's manifest. Null for a run with no recorded backend, or the upstream one, and no file.
 */
export async function fidelityFor(deps: Pick<Deps, "modelBackend">, dir: string): Promise<z.infer<typeof fidelitySchema> | null> {
  let body: string | null = null;
  try {
    body = await readFile(fidelityFile(dir), "utf8");
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e;
  }
  const record = body === null ? null : fidelitySchema.parse(JSON.parse(body));
  if (deps.modelBackend === undefined || deps.modelBackend === UPSTREAM_MODEL_BACKEND) return record;
  if (record === null) throw new Error(`the model is reached through ${deps.modelBackend}, not the posted campaigns' endpoint: run the fidelity command before the core`);
  if (record.modelBackend !== deps.modelBackend) throw new Error(`fidelity.json was measured through ${record.modelBackend}, this run uses ${deps.modelBackend}`);
  if (!record.pass) throw new Error(`the fidelity gate failed for ${deps.modelBackend}: its controls do not match the posted campaign's; no provider core call is made`);
  return record;
}

/** Every eligible provider on the allowed core, task-major, after the control gates passed. */
export async function runCore({ deps, campaign }: { deps: Deps; campaign: string }) {
  const frozen = await loadFrozen({ repo: deps.repo, campaign, implementation: "must-match" });
  const { core, round } = await allowedCore(frozen.paths.dir);
  const ids = runIds(campaign);
  const fidelity = await fidelityFor(deps, frozen.paths.dir);
  const { plans, subjects } = await providersFor(deps, ids.core, { kind: "core", tasks: core.length }, frozen.manifest);
  deps.report?.({ runId: ids.core, phase: "core", tasks: core.length, providers: plans });
  const out = await runPhase({ root: results(deps), runId: ids.core, campaign, phase: "core", freezeManifestSha256: frozen.manifestSha256, implementationSha256: frozen.implementation.current, client: deps.client, units: providerUnits(core, subjects), env: env(deps, frozen.manifest.seed, seedsFor(frozen.manifest)), budget: plans, historyRuns: ids.controls.slice(0, round + 1), report: deps.report, modelBackend: deps.modelBackend, ...(fidelity === null ? {} : { fidelity }) });
  return { runId: ids.core, plans, ...out };
}

// ---------- Rows for the report ----------

/**
 * A results.jsonl row as the report reads it: the attempt's own success and its per-field verdicts, kept apart, the
 * raw-mode check of its window (null for a control, which calls no provider), and its lane and agent run (absent on
 * rows written before lanes and seeds: the default lane, run 1).
 */
const rowSchema = z.object({ taskId: z.string(), provider: z.string(), windowId: z.string(), startedAt: z.iso.datetime(), success: z.boolean(), fields: z.array(z.object({ name: z.string(), pass: z.boolean() })), raw: rawCheckSchema.nullable(), v3: z.object({ lane: z.enum(V3_LANES).optional(), seed: z.number().int().min(1).optional() }).passthrough().optional() }).passthrough();
type Field = V3Rows["attempts"][number]["fields"][number];

/** A raw.jsonl row (src/v3/window.ts RawRow): the harness's own provider call in one window, graded with no model. */
const rawRowSchema = z.object({
  kind: z.literal("raw"),
  windowId: z.string(),
  taskId: z.string(),
  provider: z.string(),
  lane: z.enum(V3_LANES),
  startedAt: z.iso.datetime(),
  raw: rawCheckSchema,
  applicable: z.boolean().optional(),
  call: z.object({ ms: z.number(), status: z.union([z.number(), z.literal("ok"), z.null()]), errorClass: z.string().nullable(), billedUsd: z.number(), billingRefusal: z.boolean() }).passthrough().nullable(),
});

function fieldsOf(task: FrozenTask, row: { readonly fields: readonly { readonly name: string; readonly pass: boolean }[] }): readonly [Field, Field, Field] {
  const [a, b, c] = task.task.fields.map((f): Field => {
    const kind = f.kind === "text" || f.kind === "identifier" || f.kind === "date" || f.kind === "text-set" ? f.kind : null;
    if (kind === null) throw new Error(`${task.task.id}: field kind ${f.kind} is not a v3 key kind`);
    return { name: f.name, kind, pass: row.fields.find((x) => x.name === f.name)?.pass ?? false };
  });
  if (!a || !b || !c) throw new Error("three fields expected");
  return [a, b, c];
}

const windowOf = (o: UnitOutcome | undefined): V3Rows["tasks"][number]["window"] => {
  if (!o || o.kind === "pending" || o.kind === "interrupted") return { kind: "excluded", exclusion: "window-interrupted" };
  const s = o.close.status;
  if (s.kind === "eligible") return { kind: "eligible" };
  return { kind: "excluded", exclusion: s.kind === "oracle-deferred" ? "oracle-unavailable" : s.exclusion };
};

async function finalWindows(deps: Deps, runId: string) {
  const storage = new Storage(results(deps), runId);
  const windows = await readWindows(storage);
  const rows = (await storage.lines("results.jsonl")).map((r) => rowSchema.parse(r));
  const raws = (await storage.lines("raw.jsonl")).map((r) => rawRowSchema.parse(r));
  return { windows, rows, raws, storage };
}

/**
 * A calls.jsonl record as the billing-stop and spend checks read it. `startedAt` is the start of the attempt (or raw
 * call) the call belongs to; a finished provider call (`kind: "provider"`) has the HTTP status, "ok", or null when no
 * response came back, and, since lanes, its window, lane and whether it was a billing or quota refusal.
 */
const callSchema = z.object({ kind: z.string(), provider: z.string(), taskId: z.string(), callId: z.string().optional(), by: z.string().optional(), startedAt: z.iso.datetime(), status: z.union([z.number(), z.string(), z.null()]).optional(), windowId: z.string().nullable().optional(), lane: z.string().optional(), billingRefusal: z.boolean().optional(), providerStatus: z.number().nullable().optional(), billing: z.object({ usd: z.number() }).passthrough().optional() }).passthrough();
export type CallRecord = z.infer<typeof callSchema>;

const isBillingRefusal = refusalRecord;

/**
 * Providers whose run hit a billing or quota refusal anywhere in the run's calls, in provider order: incomplete, so
 * never ranked. The first refusal is the earliest start among attempts with a refused call. A task counts as finished
 * before the stop when the provider's final attempt on it (`attempts`: raw calls since raw mode exists, agent
 * attempts before) started no later than that and had no refused call itself (calls and attempts join on window
 * when both carry one, else on task and start time). Pure.
 */
export function billingStops({ calls, attempts }: { calls: readonly CallRecord[]; attempts: readonly { readonly provider: string; readonly taskId: string; readonly startedAt: string; readonly windowId?: string }[] }): NotRanked[] {
  const refused = new Map<string, CallRecord[]>();
  // A refusal is journaled when seen and again in the call's own record: one call, counted once.
  const seen = new Set<string>();
  const once = (c: CallRecord) => c.callId === undefined || (!seen.has(c.callId) && Boolean(seen.add(c.callId)));
  for (const c of calls.filter(isBillingRefusal).filter(once)) refused.set(c.provider, [...(refused.get(c.provider) ?? []), c]);
  return [...refused].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([provider, calls]) => {
    const first = Math.min(...calls.map((c) => Date.parse(c.startedAt)));
    const refusedWindows = new Set(calls.flatMap((c) => (c.windowId ? [c.windowId] : [])));
    const refusedAttempts = new Set(calls.map((c) => `${c.taskId}|${Date.parse(c.startedAt)}`));
    const wasRefused = (a: (typeof attempts)[number]) => (a.windowId !== undefined && refusedWindows.has(a.windowId)) || refusedAttempts.has(`${a.taskId}|${Date.parse(a.startedAt)}`);
    const finishedTaskIds = [...new Set(attempts.filter((a) => a.provider === provider && Date.parse(a.startedAt) <= first && !wasRefused(a)).map((a) => a.taskId))];
    const firstCall = calls.find((c) => Date.parse(c.startedAt) === first);
    const status = firstCall?.providerStatus ?? firstCall?.status;
    return { provider, kind: "billing-stop", status: status === 403 || status === 429 ? status : 402, firstRefusalAt: new Date(first).toISOString(), refusedCalls: calls.length, finishedTaskIds };
  });
}

const isV3Provider = (p: string): p is V3ProviderId => (V3_PROVIDERS as readonly string[]).includes(p);
const isMatrixProvider = (p: string): p is MatrixProviderId => (MATRIX_PROVIDERS as readonly string[]).includes(p);

/** The providers a frozen campaign may run: a matrix row and a run verdict in its own frozen worksheet. */
export async function campaignProviders(repo: string, campaign: string): Promise<V3ProviderId[]> {
  const frozen = await loadFrozen({ repo, campaign, implementation: "may-differ" });
  const worksheet = parseWorksheet(await readFile(join(repo, worksheetOf(frozen.manifest)), "utf8"));
  const matrix = await loadSettingsMatrix(pathToFileURL(join(repo, matrixOf(frozen.manifest))));
  return V3_PROVIDERS.filter((p) => matrix.rows[p] && worksheet[p]);
}

const runManifestSchema = z.object({
  protocol: z.string().optional(),
  seeds: z.number().int().min(1).optional(),
  units: z.array(z.object({ subject: z.string(), providers: z.array(z.string()) }).passthrough()),
  budget: z.array(z.union([z.object({ kind: z.literal("not-run"), provider: z.string(), reason: z.string(), availableUsd: z.number().nullable() }).passthrough(), z.object({ kind: z.literal("run") }).passthrough()])).optional(),
}).passthrough();

/** A run's saved manifest.json (src/v3/campaign.ts), or null before the run has started. */
async function readRunManifest(storage: Storage) {
  try {
    return runManifestSchema.parse(JSON.parse(await readFile(join(storage.directory, "manifest.json"), "utf8")));
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return null;
    throw e;
  }
}

/** The provider and lane labels of the run's provider windows, in the order the run dispatched them. */
const savedSubjects = (manifest: NonNullable<Awaited<ReturnType<typeof readRunManifest>>>) => manifest.units.find((u) => u.subject === "providers")?.providers ?? [];

/** Every provider and lane the run planned, so a lane with no result at all still shows as not covered. */
function rosterOf(manifest: Awaited<ReturnType<typeof readRunManifest>>) {
  const labels = [...new Set((manifest?.units ?? []).flatMap((u) => u.providers))].sort();
  return labels.map((label) => {
    const [provider = label, lane] = label.split("@");
    return { provider, lane: lane === "recommended" ? ("recommended" as const) : ("default" as const) };
  });
}

/**
 * Earlier campaigns whose core run actually ran tasks this core shares: frozen before this one, and counted from the
 * tasks in their own core run's results, so repaired cores count and unrun campaigns don't. The recommended-lane
 * configs were settled after those runs, so on the shared tasks the recommended lane is a post-hoc rerun.
 */
async function priorCores(deps: Deps, campaign: string, core: readonly FrozenTask[]) {
  const ids = new Set(core.map((t) => t.task.id));
  const root = join(deps.repo, "results", "campaign-v3");
  const frozenAtOf = z.object({ frozenAt: z.string() }).passthrough();
  const frozenAt = frozenAtOf.parse(JSON.parse(await readFile(join(root, campaign, "freeze-manifest.json"), "utf8"))).frozenAt;
  const out: { campaign: string; sharedTasks: number }[] = [];
  for (const entry of (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name !== campaign).map((e) => e.name).sort()) {
    const manifest = join(root, entry, "freeze-manifest.json");
    if (!(await exists(manifest))) continue;
    if (Date.parse(frozenAtOf.parse(JSON.parse(await readFile(manifest, "utf8"))).frozenAt) >= Date.parse(frozenAt)) continue;
    // Read only, never through Storage.lines, which trims another run's torn tail.
    let body: string;
    try {
      body = await readFile(join(results(deps), runIds(entry).core, "results.jsonl"), "utf8");
    } catch (e) {
      if (e instanceof Error && "code" in e && e.code === "ENOENT") continue;
      throw e;
    }
    const committed = body.slice(0, body.lastIndexOf("\n") + 1).split("\n").filter(Boolean);
    const taskIds = new Set(committed.map((l) => z.object({ taskId: z.string() }).passthrough().parse(JSON.parse(l)).taskId));
    const shared = [...taskIds].filter((id) => ids.has(id)).length;
    if (shared > 0) out.push({ campaign: entry, sharedTasks: shared });
  }
  return out;
}

/**
 * Provider spend per lane over the given windows: every physical call, raw or agent, at its billed amount, and a call
 * that never finished at the reservation it keeps; a reservation released unsent counts nothing. Pure.
 */
export function physicalSpend(calls: readonly CallRecord[], windows: ReadonlySet<string>): NonNullable<V3Rows["spend"]> {
  const physical = new Map<string, { c: CallRecord; finished: boolean }>();
  // A reservation released because its request was never sent is no spend at all.
  const unsentIds = new Set(calls.flatMap((c) => (c.kind === "provider-unsent" && c.callId !== undefined ? [c.callId] : [])));
  for (const c of calls) {
    if (c.callId !== undefined && unsentIds.has(c.callId)) continue;
    if ((c.kind !== "provider" && c.kind !== "provider-dispatch") || !c.windowId || !windows.has(c.windowId) || c.callId === undefined) continue;
    if (c.kind === "provider") physical.set(c.callId, { c, finished: true });
    else if (!physical.has(c.callId)) physical.set(c.callId, { c, finished: false });
  }
  const spend = new Map<string, NonNullable<V3Rows["spend"]>[number]>();
  for (const { c, finished } of physical.values()) {
    const lane = c.lane === "tuned" ? "recommended" : "default";
    const k = `${c.provider}|${lane}`;
    const s = spend.get(k) ?? { provider: c.provider, lane, usd: 0, physicalCalls: 0, rawUsd: 0, rawCalls: 0, interruptedCalls: 0 };
    const usd = c.billing?.usd ?? 0;
    const raw = c.by === "raw";
    spend.set(k, { ...s, usd: s.usd + usd, physicalCalls: s.physicalCalls + 1, rawUsd: (s.rawUsd ?? 0) + (raw ? usd : 0), rawCalls: (s.rawCalls ?? 0) + (raw ? 1 : 0), interruptedCalls: (s.interruptedCalls ?? 0) + (finished ? 0 : 1) });
  }
  return [...spend.values()];
}

/** A key field's value as one comparable string, for the drift log. */
const keyText = (k: KeyField) => (k.kind === "text-set" ? [...k.items].sort().join(" | ") : k.value);

/**
 * Answer-key drift: every field whose live key at a task's final window opening differs from the key frozen at
 * screening. Keys are refreshed from the official source in every window, so drift never fails a provider; this log
 * shows how far the frozen keys had moved by run day. Reads the run's private oracle key log.
 */
async function keyDrift(storage: Storage, core: readonly FrozenTask[], finalWindow: (taskId: string) => string | null) {
  const line = z.object({ taskId: z.string(), windowId: z.string().optional(), phase: z.string().optional(), at: z.string(), key: z.array(keyFieldSchema) }).passthrough();
  let body = "";
  try {
    body = await readFile(join(storage.privateDirectory, "oracle-keys.jsonl"), "utf8");
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e;
  }
  const lines = body.slice(0, body.lastIndexOf("\n") + 1).split("\n").filter(Boolean).map((l) => line.parse(JSON.parse(l)));
  let compared = 0;
  const items = core.flatMap((t) => {
    const w = finalWindow(t.task.id);
    const live = lines.find((l) => l.taskId === t.task.id && l.windowId === w && l.phase === "open");
    if (!live) return [];
    compared++;
    return driftOf(t.screeningKey, live.key).map((d) => ({ taskId: t.task.id, ...d, at: live.at }));
  });
  // How many tasks had a live key to compare: with none, no drift is "not checked", never "no movement".
  return { items, compared };
}

/**
 * The v3 rows file (measure/v3.ts `v3RowsSchema`) for a phase: every task of the phase's core with its final
 * window, the attempts from that window only (every lane and agent run), the raw-mode results of that window, and,
 * for the core, both controls on every task of the round that decided. A task that has no final window, or whose
 * window never closed, is `window-interrupted`. Each attempt and control keeps its own success (a deadline, protocol,
 * budget or parse failure fails it whatever the fields say) apart from its field verdicts. The freeze's entity and
 * field replacements for the phase's set come along, with provider spend per lane and the answer-key drift. A
 * provider whose run's own calls.jsonl shows a billing or quota refusal is listed in `notRanked` as incomplete (its
 * attempts stay), and the frozen budget worksheet's `not run` providers in `notRun`.
 */
export async function buildRows({ deps, campaign, phase }: { deps: Deps; campaign: string; phase: "core" | "pilot" }): Promise<V3Rows> {
  const frozen = await loadFrozen({ repo: deps.repo, campaign, implementation: "may-differ" });
  const ids = runIds(campaign);
  const { core, controlCore, round } = phase === "core" ? await allowedCore(frozen.paths.dir) : { core: frozen.pilot, controlCore: [], round: null };
  const run = await finalWindows(deps, phase === "core" ? ids.core : ids.pilot);
  const tasks: V3Rows["tasks"] = [];
  const attempts: V3Rows["attempts"][number][] = [];
  const raws: NonNullable<V3Rows["raws"]>[number][] = [];
  const started: { provider: string; taskId: string; startedAt: string; windowId?: string }[] = [];
  const closedWindows = new Map<string, string>();
  for (const t of core) {
    const outcome = outcomeOf(run.windows.get(unitKey(t.task.id, "providers")) ?? []);
    tasks.push({ taskId: t.task.id, source: t.source, operator: t.operator, platform: t.stack, label: t.label, labelDrift: outcome.kind === "closed" && outcome.close.labelDrift, window: windowOf(outcome) });
    if (outcome.kind !== "closed") continue;
    closedWindows.set(t.task.id, outcome.windowId);
    const windowRaws = run.raws.filter((r) => r.windowId === outcome.windowId && r.taskId === t.task.id);
    for (const r of windowRaws) {
      started.push({ provider: r.provider, taskId: t.task.id, startedAt: r.startedAt, windowId: r.windowId });
      raws.push({ taskId: t.task.id, provider: r.provider, lane: r.lane, ...(r.applicable === undefined ? {} : { applicable: r.applicable }), raw: r.raw.kind === "graded" ? { ...r.raw, fields: r.raw.fields.map((f) => ({ name: f.name, pass: f.pass })) } : r.raw, call: r.call ? { ms: r.call.ms, status: r.call.status, errorClass: r.call.errorClass, billedUsd: r.call.billedUsd } : null });
    }
    for (const row of run.rows.filter((r) => r.windowId === outcome.windowId && r.taskId === t.task.id)) {
      const lane = row.v3?.lane ?? "default";
      const seed = row.v3?.seed ?? 1;
      const label = lane === "recommended" ? `${row.provider}@recommended` : row.provider;
      const stale = outcome.close.attempts.find((a) => a.provider === label && (a.seed ?? 1) === seed)?.staleContent ?? false;
      if (row.raw === null) throw new Error(`${t.task.id} ${row.provider}: a provider attempt has no answer-in-response check`);
      if (windowRaws.length === 0) started.push({ provider: row.provider, taskId: t.task.id, startedAt: row.startedAt });
      attempts.push({ taskId: t.task.id, provider: row.provider, lane, seed, success: row.success, fields: fieldsOf(t, row), staleContent: stale, raw: { ...row.raw, ...(row.raw.kind === "graded" ? { fields: row.raw.fields.map((f) => ({ name: f.name, pass: f.pass })) } : {}) } });
    }
  }
  const controls: V3Rows["controls"][number][] = [];
  if (round !== null) {
    const ctl = await finalWindows(deps, ids.controls[round]);
    for (const t of controlCore)
      for (const control of V3_CONTROLS satisfies readonly V3Control[]) {
        const outcome = outcomeOf(ctl.windows.get(unitKey(t.task.id, `control:${control}`)) ?? []);
        const w = windowOf(outcome);
        const row = outcome.kind === "closed" ? ctl.rows.find((r) => r.windowId === outcome.windowId) : undefined;
        controls.push({ control, taskId: t.task.id, window: w.kind === "eligible" && row ? { kind: "graded", success: row.success, fields: fieldsOf(t, row) } : { kind: "excluded", exclusion: w.kind === "excluded" ? w.exclusion : "window-interrupted" } });
      }
  }
  const set = phase === "core" ? frozen.manifest.core : frozen.manifest.pilot;
  const freeze = { replacements: set.replacements, replacedFields: set.replacedFields.map((f) => ({ taskId: f.task, replaced: f.replaced })) };
  const calls = (await run.storage.lines("calls.jsonl")).map((c) => callSchema.parse(c));
  const notRanked = billingStops({ calls, attempts: started });
  // A provider held on resume (an interrupted call with no recorded outcome) is never ranked either.
  const held = heldProviders(calls).filter(([p]) => !notRanked.some((s) => s.provider === p)).map(([provider, reason]) => ({ provider, reason }));
  // Provider spend per lane over the eligible tasks' final windows: every physical call, raw or agent, at its billed
  // amount, and a call that never finished at the reservation it keeps. Excluded windows' spend is not counted.
  const eligibleWindows = new Set(tasks.flatMap((t) => {
    const w = t.window.kind === "eligible" ? closedWindows.get(t.taskId) : undefined;
    return w === undefined ? [] : [w];
  }));
  const spend = physicalSpend(calls, eligibleWindows);
  // The run's own manifest: the provider and lane roster it planned, and providers its plan left out for balance.
  const runManifest = await readRunManifest(run.storage);
  // loadFrozen has checked the worksheet against the freeze, so this is the list the campaign was planned with.
  const notRun = parseNotRun(await readFile(join(deps.repo, worksheetOf(frozen.manifest)), "utf8"));
  for (const plan of runManifest?.budget ?? [])
    if (plan.kind === "not-run" && isV3Provider(plan.provider) && !notRun.some((n) => n.provider === plan.provider)) notRun.push({ provider: plan.provider, reason: plan.reason, balance: plan.availableUsd === null ? null : `$${plan.availableUsd.toFixed(4)} usable at planning`, worstCasePerCall: null });
  const drift = await keyDrift(run.storage, core, (id) => closedWindows.get(id) ?? null);
  // The agent runs per task the run was started with, pinned in its own manifest.
  const seeds = runManifest?.seeds;
  const roster = seeds === undefined ? [] : rosterOf(runManifest);
  const matrix = await loadSettingsMatrix(pathToFileURL(join(deps.repo, matrixOf(frozen.manifest))));
  const notes = [...new Set(roster.map((r) => r.provider))].flatMap((p) => {
    const row = isMatrixProvider(p) ? matrix.rows[p] : undefined;
    return row ? settingsNotes(row) : [];
  });
  return {
    campaign,
    phase,
    tasks,
    attempts,
    controlCore: controlCore.map((t) => t.task.id),
    controls,
    freeze,
    notRanked,
    ...(held.length ? { held } : {}),
    notRun,
    // The evidence protocol the run was started under, pinned in its manifest: never inferred from which rows exist.
    evidence: runManifest?.protocol === V3_RUN_PROTOCOL ? "harness-call" : "agent-first-call",
    ...(run.raws.length || seeds !== undefined ? { raws, spend } : {}),
    ...(seeds === undefined ? {} : { agentSeeds: seeds, roster, priorCores: await priorCores(deps, campaign, core) }),
    ...(notes.length ? { settingsNotes: notes } : {}),
    keyDrift: drift.items,
    keyDriftCompared: drift.compared,
  };
}

/** Per-field drift between a frozen screening key and a live key, as comparable strings. Pure. */
export function driftOf(frozen: readonly KeyField[], live: readonly KeyField[]) {
  return frozen.flatMap((f) => {
    const now = live.find((k) => k.name === f.name);
    if (!now || keyText(now) === keyText(f)) return [];
    return [{ field: f.name, frozen: keyText(f), live: keyText(now) }];
  });
}

/**
 * Run-day key refresh: fetches every core task's key from its official source once (free, read-only oracle APIs)
 * and logs which fields moved since screening, to results/campaign-v3/<campaign>/key-refresh-<UTC date>.json. Task
 * windows fetch their own keys again, so this log informs; it never changes how a provider is graded.
 */
export async function refreshKeys({ deps, campaign }: { deps: Deps; campaign: string }) {
  const frozen = await loadFrozen({ repo: deps.repo, campaign, implementation: "may-differ" });
  // The controls-approved core once the controls have decided (repaired tasks in, dropped ones out); the draw before.
  const core = (await exists(verdictFile(frozen.paths.dir))) ? (await allowedCore(frozen.paths.dir)).core : frozen.core;
  const day = new Date(deps.clock.now()).toISOString().slice(0, 10);
  const storage = new Storage(results(deps), parseV3RunId(`wb-v3-${campaign}-keys-${day.replace(/-/g, "")}`));
  await storage.init();
  const oracle = new Oracle({ storage, transport: deps.transport, clock: deps.clock, intervalMs: deps.oracleIntervalMs, retryMs: deps.oracleRetryMs });
  const tasks = [];
  for (const t of core) {
    const f = await oracle.fetch({ source: t.source, entityId: t.entityId, keyNames: t.keyNames, context: { windowId: `refresh-${day}`, taskId: t.task.id, phase: "open" } });
    tasks.push(f.kind === "ok" ? { taskId: t.task.id, kind: "ok" as const, at: f.at, drift: driftOf(t.screeningKey, f.key) } : { taskId: t.task.id, kind: "failed" as const, at: f.at, reason: f.reason });
  }
  const out = { campaign, day, tasks: tasks.length, fetched: tasks.filter((x) => x.kind === "ok").length, drifted: tasks.filter((x) => x.kind === "ok" && x.drift.length > 0).length, rows: tasks };
  const path = join(frozen.paths.dir, `key-refresh-${day}.json`);
  await writeFile(path, `${JSON.stringify(out, null, 2)}\n`);
  return { path, ...out };
}
