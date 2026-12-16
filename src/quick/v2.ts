// The v2 sets: the frozen core tasks of one track, the first call v2's runner makes for a task (src/run/index.ts:
// `invoke` with the task's initial arguments on the default lane), and measure/retrieval.ts's "answer in response".
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { initialArgs, invoke } from "../agent/tools.ts";
import { redact } from "../adapters/http.ts";
import { taskSchema } from "../core/schema.ts";
import type { Adapter, ExpectedField, Task, ToolOutcome, Track } from "../core/types.ts";
import { V2_RAW_RULES } from "../raw/index.ts";
import { TRACK_LIMITS } from "../run/config.ts";
import { gradeRetrieval } from "../../measure/retrieval.ts";
import { callReason, missReason } from "./reason.ts";
import { notRun, type CallRecord, type QuickSet, type QuickTask, type SetId, type TaskContext, type TaskOutcome } from "./types.ts";

export const V2_TRACKS = { "v2-scrape": "scrape", "v2-search": "search", "v2-map": "map", "v2-crawl": "crawl" } as const satisfies Partial<Record<SetId, Track>>;
export type V2SetId = keyof typeof V2_TRACKS;
export const isV2Set = (id: SetId): id is V2SetId => id in V2_TRACKS;

/** A key resolved again from its official source, or why that failed. */
export type RefreshedKey = { readonly kind: "ok"; readonly expected: Task["expected"] } | { readonly kind: "failed"; readonly error: string };
export type RefreshedKeys = Readonly<Record<string, RefreshedKey>>;

/** The frozen core of one v2 track with its corrected keys, in task id order. */
export async function v2Core(repo: string, track: Track): Promise<Task[]> {
  const read = async (path: string): Promise<unknown> => JSON.parse(await readFile(join(repo, "results", path), "utf8"));
  const kept = new Map(z.array(taskSchema).parse(await read(`wb-v2-corrected/tasks/${track}.json`)).map((t) => [t.id, t]));
  const core = z.array(z.object({ id: z.string() })).parse(await read(`campaign-v2/core-${track}.json`));
  return core.flatMap((c) => kept.get(c.id) ?? []).sort((a, b) => (a.id < b.id ? -1 : 1));
}

const driftSchema = z.object({ tasks: z.array(z.object({ taskId: z.string(), drifted: z.boolean().optional() })) });
/** Tasks a posted drift check (results/measure-v2-<provider>/drift.json) found a moved key for. */
export async function knownMovedKeys(repo: string): Promise<ReadonlySet<string>> {
  const moved = new Set<string>();
  for (const dir of (await readdir(join(repo, "results"))).filter((d) => d.startsWith("measure-v2-")).sort()) {
    let body: string;
    try {
      body = await readFile(join(repo, "results", dir, "drift.json"), "utf8");
    } catch (e) {
      if (e instanceof Error && "code" in e && e.code === "ENOENT") continue;
      throw e;
    }
    for (const t of driftSchema.parse(JSON.parse(body)).tasks) if (t.drifted) moved.add(t.taskId);
  }
  return moved;
}

export function callRecord(outcome: ToolOutcome, stored: { readonly sha256: string; readonly path: string } | null): CallRecord {
  return {
    ms: Math.round(outcome.ms),
    status: outcome.kind === "ok" ? "ok" : outcome.status,
    errorClass: outcome.kind === "error" ? outcome.error : null,
    usd: outcome.billing.usd,
    costBasis: outcome.billing.basis,
    responseSha256: stored?.sha256 ?? null,
    privatePath: stored?.path ?? null,
  };
}

export async function checkV2({ task, expected, adapter, ctx, key }: { task: Task; expected: readonly ExpectedField[]; adapter: Adapter; ctx: TaskContext; key: Pick<TaskOutcome, "keySource" | "keyMoved"> }): Promise<TaskOutcome> {
  const limit = TRACK_LIMITS[task.track].ms;
  // The adapter holds itself to `timeoutMs`; the signal's own deadline ends a call that ignores it.
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(limit + 5_000)]);
  const outcome = await invoke(adapter, task.track, initialArgs(task.input), { lane: "default", timeoutMs: limit, signal }, 0);
  const stored = await ctx.store(redact(JSON.stringify(outcome)));
  const call = callRecord(outcome, stored);
  const [first, ...rest] = expected;
  if (!first) throw new Error(`${task.id} has no key`);
  const graded = gradeRetrieval({ ...task, expected: [first, ...rest] }, [outcome]);
  if (outcome.kind === "error" && outcome.error === "network") return { ...key, verdict: "lost", reason: "error-network", call };
  if (graded.kind === "not-applicable") return { ...key, verdict: "n/a", reason: "script-cannot-decide", call };
  if (graded.pass) return { ...key, verdict: "pass", reason: null, call };
  const reason = outcome.kind === "error" ? callReason(outcome) : missReason({ expected, input: task.input, data: outcome.data, rules: V2_RAW_RULES });
  return { ...key, verdict: "miss", reason, call };
}

export async function v2Set({ repo, id, adapter, lane, refreshed }: { repo: string; id: V2SetId; adapter: Adapter; lane: "default" | "recommended"; refreshed: RefreshedKeys | null }): Promise<QuickSet> {
  const track = V2_TRACKS[id];
  if (lane !== "default") return notRun(id, "v2 has no recommended lane; its tasks run on the default lane");
  if (!adapter[track]) return notRun(id, `the ${adapter.id} adapter has no ${track} call`);
  const [core, moved] = await Promise.all([v2Core(repo, track), knownMovedKeys(repo)]);
  const failedRefresh = refreshed ? core.filter((t) => refreshed[t.id]?.kind !== "ok").length : 0;
  const tasks = core.map((task): QuickTask => {
    const fresh = refreshed?.[task.id];
    const expected = fresh?.kind === "ok" ? fresh.expected : task.expected;
    const key = fresh?.kind === "ok" ? ({ keySource: "refreshed", keyMoved: !isDeepStrictEqual(fresh.expected, task.expected) } as const) : ({ keySource: "frozen", keyMoved: moved.has(task.id) } as const);
    return { id: task.id, family: task.family, run: (ctx) => checkV2({ task, expected, adapter, ctx, key }) };
  });
  const flagged = tasks.length ? core.filter((t) => moved.has(t.id)).length : 0;
  return {
    id,
    status: "ready",
    tasks,
    serial: false,
    notes: [
      ...(refreshed ? [`Keys resolved again from their official sources${failedRefresh ? `; ${failedRefresh} could not be and keep the frozen key` : ""}.`] : [`Frozen keys${flagged ? `; ${flagged} are known to have moved since (posted drift checks)` : ""}.`]),
    ],
  };
}
