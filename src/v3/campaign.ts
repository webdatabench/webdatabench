// A v3 phase run: task windows in task-major order, written only under results/<runId>/ and
// results/raw-private/<runId>/. Resume never mixes windows: a window without a completion marker is excluded whole as
// `window-interrupted` and its rows are kept; a deferred oracle failure gets one retry window at the end of the run;
// a control window that is excluded gets one rerun (plan: Gates, control eligibility).
import { createHash } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { acquireLock, Storage } from "../run/storage.ts";
import { V3_SYSTEM_PROMPT, V3_TOOLS } from "./agent.ts";
import { subjectLabel } from "./attempt.ts";
import type { FrozenTask } from "./freeze.ts";
import { keyFieldSchema } from "./freeze.ts";
import type { KeyField } from "./match.ts";
import type { Oracle } from "./oracle.ts";
import { V3_LIMITS, V3_MODEL_ALLOWANCE_USD, V3_PROFILE, v3Directories, type V3RunId } from "./profile.ts";
import { refusalRecord } from "./session.ts";
import { runWindow, stopRegistry, subjectKey, type Subject, type SubjectKey, type WindowEnv, type WindowStatus } from "./window.ts";

export type Unit = { readonly frozen: FrozenTask; readonly subject: Subject };
export const unitKey = (taskId: string, subject: SubjectKey) => `${taskId}|${subject}`;

const status = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("eligible") }),
  z.object({ kind: z.literal("excluded"), exclusion: z.enum(["unstable", "page-lag", "reference-unavailable", "oracle-unavailable"]) }),
  z.object({ kind: z.literal("oracle-deferred") }),
]) satisfies z.ZodType<WindowStatus>;
const subject = z.custom<SubjectKey>((v) => typeof v === "string" && (v === "providers" || v.startsWith("control:")));
const windowLine = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("window-open"), windowId: z.string(), taskId: z.string(), subject, order: z.array(z.string()), retryOf: z.string().nullable(), at: z.string() }),
  z.object({
    kind: z.literal("window-close"),
    windowId: z.string(),
    taskId: z.string(),
    subject,
    status,
    labelDrift: z.boolean(),
    attempts: z.array(z.object({ provider: z.string(), success: z.boolean(), staleContent: z.boolean(), lane: z.enum(["default", "recommended"]).optional(), seed: z.number().int().min(1).optional() })),
  }).passthrough(),
]);

/** A unit's windows, oldest first, each with its close marker or none. */
export type WindowRecord = { readonly windowId: string; readonly retryOf: string | null; readonly close: z.infer<typeof windowLine> & { kind: "window-close" } | null };

export async function readWindows(storage: Storage): Promise<Map<string, WindowRecord[]>> {
  const out = new Map<string, WindowRecord[]>();
  const lines = (await storage.lines("windows.jsonl")).map((l) => windowLine.parse(l));
  for (const line of lines) {
    const k = unitKey(line.taskId, line.subject);
    const list = out.get(k) ?? [];
    if (line.kind === "window-open") list.push({ windowId: line.windowId, retryOf: line.retryOf, close: null });
    else {
      const i = list.findIndex((w) => w.windowId === line.windowId);
      const w = list[i];
      if (!w || w.close) throw new Error(`window ${line.windowId} closed without an open record, or twice`);
      list[i] = { ...w, close: line };
    }
    out.set(k, list);
  }
  return out;
}

/** What a unit's final window says. `window-interrupted` is a window that never wrote its marker. */
export type UnitOutcome =
  | { readonly kind: "pending" }
  | { readonly kind: "interrupted"; readonly windowId: string }
  | { readonly kind: "closed"; readonly windowId: string; readonly close: NonNullable<WindowRecord["close"]> };

export function outcomeOf(windows: readonly WindowRecord[]): UnitOutcome {
  const last = windows.at(-1);
  if (!last) return { kind: "pending" };
  return last.close ? { kind: "closed", windowId: last.windowId, close: last.close } : { kind: "interrupted", windowId: last.windowId };
}

/**
 * Whether a unit gets another window at the end of the run. Provider windows: only an opening oracle failure, once.
 * Control windows: any window without a valid result (excluded, deferred or interrupted), once.
 */
export function wantsRerun(subjectOf: SubjectKey, windows: readonly WindowRecord[]): boolean {
  if (windows.length !== 1) return false;
  const o = outcomeOf(windows);
  if (subjectOf === "providers") return o.kind === "closed" && o.close.status.kind === "oracle-deferred";
  return o.kind === "interrupted" || (o.kind === "closed" && o.close.status.kind !== "eligible");
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** How a run's windows gather evidence: `v3.1-raw` makes the harness's raw call before the agent runs. */
export const V3_RUN_PROTOCOL = "v3.1-raw";

const refusalLine = z.object({ kind: z.string(), provider: z.string(), status: z.unknown().optional(), providerStatus: z.number().nullable().optional(), billingRefusal: z.boolean().optional(), startedAt: z.string().optional() }).passthrough();
/** Providers with a billing or quota refusal among a run's provider calls, with the stop reason, earliest first. */
export function refusedProviders(lines: readonly unknown[]): [string, string][] {
  const out = new Map<string, string>();
  for (const l of lines.map((x) => refusalLine.parse(x))) {
    if (!refusalRecord(l) || out.has(l.provider)) continue;
    out.set(l.provider, `stopped: billing or quota refusal (HTTP ${String(l.providerStatus ?? l.status)}) at ${l.startedAt ?? "an earlier window"}`);
  }
  return [...out];
}

const dispatchLine = z.object({ kind: z.string(), provider: z.string(), callId: z.string().optional(), startedAt: z.string().optional() }).passthrough();
/**
 * Providers held on resume: a call that was dispatched but has no recorded outcome (no `provider`, `provider-unsent`
 * or `provider-refusal` record) may have been refused, and nothing proves it wasn't. The provider makes no further
 * call in this run, so it is incomplete and never ranked; a new run ID starts it clean.
 */
export function heldProviders(lines: readonly unknown[]): [string, string][] {
  const parsed = lines.map((x) => dispatchLine.parse(x));
  const resolved = new Set(parsed.flatMap((l) => (l.callId !== undefined && (l.kind === "provider" || l.kind === "provider-unsent" || l.kind === "provider-refusal") ? [l.callId] : [])));
  const out = new Map<string, string>();
  for (const l of parsed)
    if (l.kind === "provider-dispatch" && l.callId !== undefined && !resolved.has(l.callId) && !out.has(l.provider))
      out.set(l.provider, `held: call ${l.callId} from ${l.startedAt ?? "an earlier window"} was interrupted with no recorded outcome, so a billing refusal can't be ruled out`);
  return [...out];
}

/** Earlier keys per task from this run's private key log (and any other runs given), for the stale-content tag. */
async function olderKeys(paths: readonly string[]): Promise<Map<string, KeyField[][]>> {
  const out = new Map<string, KeyField[][]>();
  const line = z.object({ taskId: z.string(), keySha256: z.string(), key: z.array(keyFieldSchema) });
  for (const path of paths) {
    let body: string;
    try {
      body = await readFile(path, "utf8");
    } catch (e) {
      if (e instanceof Error && "code" in e && e.code === "ENOENT") continue;
      throw e;
    }
    for (const raw of body.slice(0, body.lastIndexOf("\n") + 1).split("\n").filter(Boolean)) {
      const l = line.parse(JSON.parse(raw));
      const list = out.get(l.taskId) ?? [];
      if (!list.some((k) => JSON.stringify(k) === JSON.stringify(l.key))) list.push(l.key);
      out.set(l.taskId, list);
    }
  }
  return out;
}

export type PhaseManifest = {
  readonly profile: typeof V3_PROFILE;
  readonly runId: string;
  readonly campaign: string;
  readonly phase: string;
  readonly freezeManifestSha256: string;
  readonly implementationSha256: string;
  readonly seed: string;
  readonly client: string;
  readonly limits: typeof V3_LIMITS;
  readonly modelAllowanceUsd: number;
  readonly systemPromptSha256: string;
  readonly toolsSha256: string;
  readonly units: readonly { readonly taskId: string; readonly subject: SubjectKey; readonly providers: readonly string[] }[];
  /** Agent runs per provider and lane; absent on runs before seeds existed (one run). */
  readonly seeds?: number;
  readonly protocol: typeof V3_RUN_PROTOCOL;
  readonly budget: unknown;
  /** How the agent model was reached (the shim's `backend`); absent on runs before it was recorded. */
  readonly modelBackend?: string;
  /** The model-endpoint fidelity gate the core run started under (src/v3/fidelity.ts). */
  readonly fidelity?: unknown;
};

/**
 * Runs every unit's window in order, then the end-of-run retries. The manifest is written once; a resume must
 * describe the same units, tasks and freeze, or it is refused.
 */
export async function runPhase({ root, runId, campaign, phase, freezeManifestSha256, implementationSha256, client, units, env, budget, historyRuns = [], report, modelBackend, fidelity }: {
  root: string;
  runId: V3RunId;
  campaign: string;
  phase: string;
  freezeManifestSha256: string;
  implementationSha256: string;
  client: string;
  units: readonly Unit[];
  /** The window environment; the oracle is built on the run's own storage, so its records land in this run. */
  env: Omit<WindowEnv, "storage" | "olderKeys" | "client" | "oracle"> & { readonly oracle: (storage: Storage) => Oracle };
  budget: unknown;
  /** Other runs whose oracle keys count as earlier history (the controls run for the core run). */
  historyRuns?: readonly string[];
  report?: (line: object) => void;
  modelBackend?: string;
  fidelity?: unknown;
}): Promise<{ readonly directory: string; readonly outcomes: ReadonlyMap<string, UnitOutcome> }> {
  const storage = new Storage(root, runId);
  const dirs = v3Directories(root, runId);
  if (storage.directory !== dirs.public || storage.privateDirectory !== dirs.private) throw new Error("v3 storage directories drifted");
  await storage.init();
  const lockPath = join(storage.directory, ".lock");
  const lock = await acquireLock(lockPath);
  try {
    const manifest: PhaseManifest = {
      profile: V3_PROFILE,
      runId,
      campaign,
      phase,
      freezeManifestSha256,
      implementationSha256,
      seed: env.seed,
      client,
      limits: V3_LIMITS,
      modelAllowanceUsd: V3_MODEL_ALLOWANCE_USD,
      systemPromptSha256: sha(V3_SYSTEM_PROMPT),
      toolsSha256: sha(JSON.stringify(V3_TOOLS)),
      units: units.map((u) => ({ taskId: u.frozen.task.id, subject: subjectKey(u.subject), providers: u.subject.kind === "providers" ? u.subject.providers.map((p) => subjectLabel(p.provider)) : [] })),
      ...(env.seeds === undefined ? {} : { seeds: env.seeds }),
      // Every window makes the harness's raw call since v3.1; a run started without it is never resumed into it.
      protocol: V3_RUN_PROTOCOL,
      budget,
      ...(modelBackend === undefined ? {} : { modelBackend }),
      ...(fidelity === undefined ? {} : { fidelity }),
    };
    // A resume must reach the model the same way; the fidelity record, like the budget, is not part of identity.
    const { fidelity: _fidelity, ...identified } = manifest;
    const identity = sha(JSON.stringify({ ...identified, budget: null, implementationSha256: phase === "pilot" ? null : implementationSha256 }));
    const manifestPath = join(storage.directory, "manifest.json");
    try {
      const saved = z.object({ identity: z.string(), protocol: z.string().optional() }).parse(JSON.parse(await readFile(manifestPath, "utf8")));
      if (saved.protocol !== V3_RUN_PROTOCOL) throw new Error(`run ${runId} was started under the ${saved.protocol ?? "pre-raw-mode"} protocol, and this code runs ${V3_RUN_PROTOCOL}; mixing them would change its evidence, so use a new run ID`);
      if (saved.identity !== identity) throw new Error(`run ${runId} was started with other units, tasks, freeze or code; use a new run ID`);
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e;
      await writeFile(manifestPath, `${JSON.stringify({ identity, ...manifest }, null, 2)}\n`, { flag: "wx" });
    }

    const keyPaths = [join(storage.privateDirectory, "oracle-keys.jsonl"), ...historyRuns.map((r) => join(root, "raw-private", r, "oracle-keys.jsonl"))];
    const keyOf = (u: Unit) => unitKey(u.frozen.task.id, subjectKey(u.subject));
    const oracle = env.oracle(storage);
    // A provider refused for billing or quota earlier in this run stays stopped on resume.
    // A provider refused, or with an interrupted call whose outcome is unknown, stays stopped on resume.
    const priorCalls = await storage.lines("calls.jsonl");
    const stopped = stopRegistry([...refusedProviders(priorCalls), ...heldProviders(priorCalls)]);
    const run = async (u: Unit, index: number, retryOf: string | null) => {
      // Re-read before every window, so earlier windows' keys count as history for later ones.
      const history = await olderKeys(keyPaths);
      const windowEnv: WindowEnv = { ...env, oracle, storage, client, stopped, olderKeys: (taskId) => history.get(taskId) ?? [] };
      const { close } = await runWindow({ env: windowEnv, frozen: u.frozen, subject: u.subject, index, retryOf });
      report?.({ task: u.frozen.task.id, subject: close.subject, retry: retryOf !== null, status: close.status, attempts: close.attempts.length, notDispatched: close.notDispatched.length });
    };
    const before = await readWindows(storage);
    for (const [index, u] of units.entries()) {
      if (env.signal?.aborted) break;
      if ((before.get(keyOf(u)) ?? []).length === 0) await run(u, index, null);
    }
    const afterMain = await readWindows(storage);
    for (const [index, u] of units.entries()) {
      if (env.signal?.aborted) break;
      const prior = afterMain.get(keyOf(u)) ?? [];
      if (wantsRerun(subjectKey(u.subject), prior)) await run(u, index, prior[0]?.windowId ?? null);
    }
    const final = await readWindows(storage);
    return { directory: storage.directory, outcomes: new Map(units.map((u) => [keyOf(u), outcomeOf(final.get(keyOf(u)) ?? [])])) };
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}
