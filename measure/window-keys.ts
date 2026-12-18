// Run-window keys for a later run (docs/MEASURE-v2.md, "A later run is graded on the keys of its own window").
//
// A campaign freezes its answer keys on the day its providers run, so every posted row is graded against what was
// true while it ran. A provider added weeks later meets keys that have since moved: a package ships a release, a
// project tags a new version. Graded on the old keys, the more current its answer, the lower its score.
//
// The rule, the same for every provider: the bench resolves every task's key again from the task's own recipe just
// before the later run's first call (the opening set) and again just after its last call (the closing set). Both sets
// are written to the run's folder and their hashes go in the run's record. The later row is ranked on the window: a
// task passes when the answer matches the opening key or the closing key, so a release that lands mid-run counts
// against no one. The frozen-key grade is kept beside it in every row and in the report.
//
// Only `expected` is ever taken from a fresh resolution. A task whose resolved instruction or input differs from the
// frozen one asks a different question, so it keeps its frozen key, and so does a task whose recipe cannot be
// resolved. Each such task is listed with its reason.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { gradeAnswer } from "../src/grade/index.ts";
import type { ExpectedField, FieldVerdict, Task, ToolOutcome } from "../src/core/types.ts";
import { gradeRetrieval } from "./retrieval.ts";

const fieldSchema: z.ZodType<ExpectedField> = z.custom<ExpectedField>((v) => typeof v === "object" && v !== null && typeof (v as { kind?: unknown }).kind === "string" && typeof (v as { name?: unknown }).name === "string");

export const keyEntrySchema = z.object({
  /** live: resolved for this set. frozen: the campaign's frozen key, kept for the reason given. */
  source: z.enum(["live", "frozen"]),
  expected: z.array(fieldSchema).min(1),
  reason: z.string().nullable(),
  /** True when the live key differs from the campaign's frozen key. */
  moved: z.boolean(),
});
export const keySetSchema = z.object({
  format: z.literal(1),
  phase: z.enum(["open", "close"]),
  campaign: z.string(),
  keysFrozen: z.string(),
  at: z.string().datetime(),
  tasks: z.record(z.string(), keyEntrySchema),
});
export type KeyEntry = z.infer<typeof keyEntrySchema>;
export type KeySet = z.infer<typeof keySetSchema>;
export type Window = { readonly open: KeySet; readonly close: KeySet };

/** Resolves one task's recipe to a fresh task. Injected, so tests and offline builds never reach the network. */
export type Resolver = (task: Task) => Promise<Task>;

/** Resolve every task again. A task that fails, or whose question changed, keeps its frozen key with the reason. */
export async function resolveKeySet(args: {
  tasks: readonly Task[];
  resolver: Resolver;
  phase: "open" | "close";
  campaign: string;
  keysFrozen: string;
  now?: () => Date;
}): Promise<KeySet> {
  const tasks: Record<string, KeyEntry> = {};
  for (const task of args.tasks) {
    try {
      const live = await args.resolver(task);
      if (live.id !== task.id) throw new Error(`resolved ${live.id}, not ${task.id}`);
      if (live.instruction !== task.instruction || !isDeepStrictEqual(live.input, task.input)) {
        tasks[task.id] = { source: "frozen", expected: [...task.expected], reason: "the resolved task asks a different question", moved: false };
        continue;
      }
      tasks[task.id] = { source: "live", expected: [...live.expected], reason: null, moved: !isDeepStrictEqual(live.expected, task.expected) };
    } catch (error) {
      tasks[task.id] = { source: "frozen", expected: [...task.expected], reason: `not resolved: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`, moved: false };
    }
  }
  return { format: 1, phase: args.phase, campaign: args.campaign, keysFrozen: args.keysFrozen, at: (args.now ?? (() => new Date()))().toISOString(), tasks };
}

export const keySetHash = (body: string): string => createHash("sha256").update(body).digest("hex");

/**
 * The window must enclose the run: the opening set before the first provider call, the closing set after the last,
 * both for the same campaign and covering every task. Returns the problems; an empty list means the window holds.
 */
export function checkWindow(window: Window, run: { campaign: string; taskIds: readonly string[]; firstCallAt: string; lastCallAt: string }): string[] {
  const problems: string[] = [];
  const { open, close } = window;
  if (open.phase !== "open" || close.phase !== "close") problems.push("the sets are not an opening and a closing set");
  for (const set of [open, close]) {
    if (set.campaign !== run.campaign) problems.push(`${set.phase} set is for ${set.campaign}, not ${run.campaign}`);
    const missing = run.taskIds.filter((id) => !Object.hasOwn(set.tasks, id));
    if (missing.length) problems.push(`${set.phase} set lacks ${missing.length} tasks, first ${missing[0]}`);
  }
  if (!(Date.parse(open.at) < Date.parse(run.firstCallAt))) problems.push(`opening set ${open.at} is not before the first call ${run.firstCallAt}`);
  if (!(Date.parse(close.at) > Date.parse(run.lastCallAt))) problems.push(`closing set ${close.at} is not after the last call ${run.lastCallAt}`);
  return problems;
}

const nonEmpty = (fields: readonly ExpectedField[]): Task["expected"] => {
  const [head, ...rest] = fields;
  if (!head) throw new Error("a key with no fields");
  return [head, ...rest];
};

/**
 * The distinct keys a task may be graded on in the window, opening first. When only one set resolved the task, that
 * live key is the only one: the frozen key the other set fell back to is out of date, and an old answer must not pass
 * on it. The frozen key decides only when neither set resolved the task.
 */
export function windowKeys(task: Task, window: Window): Task["expected"][] {
  const sets = [window.open.tasks[task.id], window.close.tasks[task.id]];
  const live = sets.filter((e) => e?.source === "live").map((e) => nonEmpty(e!.expected));
  const [open, close] = live;
  if (!open) return [task.expected];
  if (!close) return [open];
  return isDeepStrictEqual(open, close) ? [open] : [open, close];
}

/** The same headline rule as the replay (measure/agent.ts): every field, except crawl, where the page set decides. */
export function headlinePass(task: Task, expected: readonly ExpectedField[], fields: readonly FieldVerdict[], parsed: boolean): boolean {
  const headline = task.track === "crawl" ? fields.filter((f) => expected.some((e) => e.name === f.name && e.kind === "url-set")) : fields;
  return parsed && headline.length > 0 && headline.every((f) => f.pass);
}

export type WindowGrade = {
  /** Passes on the opening or the closing key. */
  readonly success: boolean;
  readonly fields: readonly FieldVerdict[];
  /** Which key passed: "open", "close", or null. */
  readonly passedOn: "open" | "close" | null;
  readonly keyMoved: boolean;
};

/** Grade one stored answer on the window's keys. `parsed` is the replay's parse === "answer". */
export function gradeOnWindow(task: Task, answer: unknown, parsed: boolean, window: Window): WindowGrade {
  const keys = windowKeys(task, window);
  const graded = keys.map((expected) => ({ expected, fields: gradeAnswer(expected, answer) }));
  const index = graded.findIndex((g) => headlinePass(task, g.expected, g.fields, parsed));
  const keyMoved = keys.some((k) => !isDeepStrictEqual(k, task.expected));
  if (index < 0) return { success: false, fields: graded[0]!.fields, passedOn: null, keyMoved };
  return { success: true, fields: graded[index]!.fields, passedOn: keys.length === 1 ? "open" : index === 0 ? "open" : "close", keyMoved };
}

/** Answer-in-response on the window's keys: graded on either key, not applicable only when both are. */
export function retrievalOnWindow(task: Task, outcomes: readonly ToolOutcome[], window: Window): boolean | null {
  const results = windowKeys(task, window).map((expected) => gradeRetrieval({ ...task, expected }, outcomes));
  const graded = results.filter((r) => r.kind === "graded");
  if (!graded.length) return null;
  return graded.some((r) => r.kind === "graded" && r.pass);
}

/** A one-line account of a key set for reports: how many tasks, how many moved, how many kept frozen and why. */
export function describeKeySet(set: KeySet, taskIds: readonly string[]): { tasks: number; live: number; moved: number; frozen: { taskId: string; reason: string }[] } {
  const entries = taskIds.map((id) => [id, set.tasks[id]] as const).filter((e): e is readonly [string, KeyEntry] => e[1] !== undefined);
  return {
    tasks: entries.length,
    live: entries.filter(([, e]) => e.source === "live").length,
    moved: entries.filter(([, e]) => e.moved).length,
    frozen: entries.filter(([, e]) => e.source === "frozen").map(([taskId, e]) => ({ taskId, reason: e.reason ?? "" })),
  };
}
