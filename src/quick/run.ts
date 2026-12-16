// Runs the tasks of one set: bounded concurrency at the provider's rate, one row appended per task as it finishes,
// bodies stored privately, and a spend limit checked before every dispatch. A second run on the same folder skips every
// task that already has a row, except rows lost to this machine's network, which are called again.
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Gate } from "../run/limits.ts";
import { QUICK_KIND } from "./label.ts";
import { rowSchema, SET_IDS, type QuickLane, type QuickRow, type QuickSet, type SetId, type Stored } from "./types.ts";

export const ROWS_FILE = "rows.jsonl";
export const PRIVATE_DIR = "private";
const rowKey = (r: Pick<QuickRow, "set" | "taskId">) => `${r.set}\n${r.taskId}`;

/** Rows in the order every file and table uses: the set's place in the list, then the task id. */
export function sortRows(rows: readonly QuickRow[]): QuickRow[] {
  return [...rows].sort((a, b) => SET_IDS.indexOf(a.set) - SET_IDS.indexOf(b.set) || (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0));
}

/** The latest row of every task in a folder. A cut-off last line (a crash mid-write) is dropped. */
export async function readRows(dir: string): Promise<QuickRow[]> {
  let body: string;
  try {
    body = await readFile(join(dir, ROWS_FILE), "utf8");
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return [];
    throw e;
  }
  const latest = new Map<string, QuickRow>();
  for (const line of body.slice(0, body.lastIndexOf("\n") + 1).split("\n").filter(Boolean)) {
    const row = rowSchema.parse(JSON.parse(line));
    latest.set(rowKey(row), row);
  }
  return sortRows([...latest.values()]);
}

/** Rewrites the row file in its stable order, one row per task, through a temporary file. */
export async function writeRows(dir: string, rows: readonly QuickRow[]): Promise<void> {
  const path = join(dir, ROWS_FILE);
  await writeFile(`${path}.tmp`, sortRows(rows).map((r) => `${JSON.stringify(r)}\n`).join(""));
  await rename(`${path}.tmp`, path);
}

/** Bodies go to `<out>/private/bodies/<sha256>.json`, owner-only, in a folder git ignores wherever `out` is. */
export async function privateStore(out: string): Promise<(body: string) => Promise<Stored>> {
  const root = join(out, PRIVATE_DIR);
  await mkdir(join(root, "bodies"), { recursive: true, mode: 0o700 });
  await writeFile(join(root, ".gitignore"), "*\n");
  return async (body) => {
    const sha256 = createHash("sha256").update(body).digest("hex");
    const path = join(PRIVATE_DIR, "bodies", `${sha256}.json`);
    await writeFile(join(out, path), body, { mode: 0o600 });
    return { sha256, path };
  };
}

export type RunState = {
  /** Reported and list-price cost of every row so far, earlier invocations included. */
  spentUsd: number;
  /** Set once the spend limit stopped a dispatch; nothing is dispatched after it. */
  stoppedForSpend: boolean;
};

export type SetRun = { readonly id: SetId; readonly planned: number; readonly resumed: number; readonly called: number; readonly notDispatched: number; readonly wallMs: number };

export async function runSet({ set, out, provider, lane, gate, maxUsd, state, prior, signal, limit, store, report }: {
  set: Extract<QuickSet, { status: "ready" }>;
  out: string;
  provider: string;
  lane: QuickLane;
  gate: Gate;
  maxUsd: number;
  state: RunState;
  /** Rows this folder already holds, from an earlier invocation. */
  prior: readonly QuickRow[];
  signal: AbortSignal;
  /** Only the first `limit` tasks, in id order, for a smoke run. */
  limit: number | null;
  store: (body: string) => Promise<Stored>;
  report: (row: QuickRow) => void;
}): Promise<SetRun> {
  const start = performance.now();
  const done = new Set(prior.filter((r) => r.set === set.id && r.verdict !== "lost").map((r) => r.taskId));
  const planned = limit === null ? set.tasks : set.tasks.slice(0, limit);
  const todo = planned.filter((t) => !done.has(t.id));
  let called = 0;
  let notDispatched = 0;
  let writes = Promise.resolve();
  const one = async (task: (typeof todo)[number]) => {
    // The limit is checked when the task's turn comes, so calls already in flight finish and are counted.
    if (signal.aborted || state.stoppedForSpend || state.spentUsd > maxUsd) {
      if (state.spentUsd > maxUsd) state.stoppedForSpend = true;
      notDispatched++;
      return;
    }
    const startedAt = new Date().toISOString();
    const outcome = await task.run({ signal, store });
    // A call cut short by an operator stop says nothing about the provider: it leaves no row and is called again.
    if (signal.aborted) {
      notDispatched++;
      return;
    }
    const row: QuickRow = { kind: QUICK_KIND, set: set.id, taskId: task.id, family: task.family, provider, lane, verdict: outcome.verdict, reason: outcome.reason, keySource: outcome.keySource, keyMoved: outcome.keyMoved, startedAt, call: outcome.call };
    state.spentUsd += row.call?.usd ?? 0;
    called++;
    writes = writes.then(() => appendFile(join(out, ROWS_FILE), `${JSON.stringify(row)}\n`));
    await writes;
    report(row);
  };
  const gated = (task: (typeof todo)[number]) =>
    gate.run(() => one(task), signal).catch((error: unknown) => {
      if (!signal.aborted) throw error;
      notDispatched++;
    });
  if (set.serial) for (const task of todo) await gated(task);
  else {
    // Every task settles before a failure is raised, so no call is left running behind an error.
    const settled = await Promise.allSettled(todo.map(gated));
    const failed = settled.find((s) => s.status === "rejected");
    if (failed) throw failed.reason;
  }
  return { id: set.id, planned: planned.length, resumed: planned.length - todo.length, called, notDispatched, wallMs: Math.round(performance.now() - start) };
}
