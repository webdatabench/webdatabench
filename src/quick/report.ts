// What a quick check writes and prints: summary.json, the plain table, a verdict list that two runs diff cleanly on,
// and the task-by-task comparison with an earlier run. Everything is sorted the same way every time.
import { percentile } from "../probes/summary.ts";
import { QUICK_KIND, QUICK_NOTICE } from "./label.ts";
import { sortRows } from "./run.ts";
import { SET_IDS, type QuickRow, type SetId } from "./types.ts";

/** A run is void when more than this share of its calls were lost to this machine's own network. */
export const VOID_LOST_SHARE = 0.1;

export type Group = {
  readonly tasks: number;
  readonly pass: number;
  /** pass + miss: the tasks a score counts. */
  readonly total: number;
  readonly notApplicable: number;
  readonly noKey: number;
  readonly lost: number;
  /** Tasks whose key is known to have moved, and how many of those missed. */
  readonly movedKeys: number;
  readonly movedKeyMisses: number;
  readonly calls: number;
  readonly medianMs: number | null;
  readonly p95Ms: number | null;
  readonly errors: Readonly<Record<string, number>>;
  readonly usd: number;
  /** Calls whose cost the provider reported; the rest are list-price figures, or zero where the adapter has none. */
  readonly reportedCostCalls: number;
};

const round = (usd: number) => Number(usd.toFixed(6));

export function group(rows: readonly QuickRow[]): Group {
  const calls = rows.flatMap((r) => (r.call ? [r.call] : []));
  const ms = calls.map((c) => c.ms);
  const errors: Record<string, number> = {};
  for (const c of calls) if (c.errorClass) errors[c.errorClass] = (errors[c.errorClass] ?? 0) + 1;
  const count = (v: QuickRow["verdict"]) => rows.filter((r) => r.verdict === v).length;
  const moved = rows.filter((r) => r.keyMoved === true);
  return {
    tasks: rows.length,
    pass: count("pass"),
    total: count("pass") + count("miss"),
    notApplicable: count("n/a"),
    noKey: count("no-key"),
    lost: count("lost"),
    movedKeys: moved.length,
    movedKeyMisses: moved.filter((r) => r.verdict === "miss").length,
    calls: calls.length,
    medianMs: ms.length ? percentile(ms, 0.5) : null,
    p95Ms: ms.length ? percentile(ms, 0.95) : null,
    errors: Object.fromEntries(Object.entries(errors).sort(([a], [b]) => (a < b ? -1 : 1))),
    usd: round(calls.reduce((sum, c) => sum + c.usd, 0)),
    reportedCostCalls: calls.filter((c) => c.costBasis === "reported").length,
  };
}

export type SetStatus = { readonly id: SetId; readonly status: "ran" | "partial" | "not-run"; readonly reason: string | null; readonly notes: readonly string[]; readonly wallMs: number | null };
export type Miss = Pick<QuickRow, "set" | "family" | "taskId" | "verdict" | "reason" | "keyMoved">;
export type Summary = {
  readonly kind: typeof QUICK_KIND;
  readonly notice: string;
  readonly provider: string;
  readonly lane: string;
  readonly void: boolean;
  readonly voidReason: string | null;
  readonly stoppedForSpend: boolean;
  readonly maxUsd: number;
  readonly usd: number;
  readonly lostShare: number;
  readonly sets: readonly (SetStatus & { readonly all: Group | null; readonly families: Readonly<Record<string, Group>> })[];
  readonly misses: readonly Miss[];
};

export function summarize({ rows, provider, lane, sets, stoppedForSpend, maxUsd }: { rows: readonly QuickRow[]; provider: string; lane: string; sets: readonly SetStatus[]; stoppedForSpend: boolean; maxUsd: number }): Summary {
  const sorted = sortRows(rows);
  // A call was attempted for every row but the ones skipped without one (a track the account does not include).
  const attempted = sorted.filter((r) => r.call !== null || r.verdict === "lost" || r.verdict === "no-key");
  const lost = sorted.filter((r) => r.verdict === "lost").length;
  const lostShare = attempted.length ? lost / attempted.length : 0;
  const isVoid = lostShare > VOID_LOST_SHARE;
  return {
    kind: QUICK_KIND,
    notice: QUICK_NOTICE,
    provider,
    lane,
    void: isVoid,
    voidReason: isVoid ? `${lost} of ${attempted.length} calls were lost to this machine's own network, more than ${VOID_LOST_SHARE * 100} percent. Nothing here says how the provider does. Run it again on the same folder to call the lost ones again.` : null,
    stoppedForSpend,
    maxUsd,
    usd: round(sorted.reduce((sum, r) => sum + (r.call?.usd ?? 0), 0)),
    lostShare: Number(lostShare.toFixed(4)),
    sets: [...sets]
      .sort((a, b) => SET_IDS.indexOf(a.id) - SET_IDS.indexOf(b.id))
      .map((s) => {
        const mine = sorted.filter((r) => r.set === s.id);
        const families = [...new Set(mine.map((r) => r.family))].sort();
        return { ...s, all: mine.length ? group(mine) : null, families: Object.fromEntries(families.map((f) => [f, group(mine.filter((r) => r.family === f))])) };
      }),
    misses: sorted.filter((r) => r.verdict !== "pass").map((r) => ({ set: r.set, family: r.family, taskId: r.taskId, verdict: r.verdict, reason: r.reason, keyMoved: r.keyMoved })),
  };
}

/** One line per task with nothing that changes between two runs of the same provider but the verdicts themselves. */
export function verdictLines(rows: readonly QuickRow[]): string {
  return ["set\tfamily\ttask\tverdict\treason\tkey", ...sortRows(rows).map((r) => [r.set, r.family, r.taskId, r.verdict, r.reason ?? "", `${r.keySource}${r.keyMoved ? ",moved" : ""}`].join("\t"))].join("\n") + "\n";
}

function columns(lines: readonly (readonly string[])[]): string[] {
  const width = (i: number) => Math.max(...lines.map((l) => (l[i] ?? "").length));
  return lines.map((l) => l.map((cell, i) => (i === l.length - 1 ? cell : cell.padEnd(width(i)))).join("  ").trimEnd());
}

const errorText = (g: Group) => Object.entries(g.errors).map(([k, n]) => `${k} ${n}`).join(", ") || "-";
const seconds = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

export function table(summary: Summary): string {
  const out: string[] = [`QUICK CHECK. ${summary.notice}`, `provider ${summary.provider}, lane ${summary.lane}, spend $${summary.usd.toFixed(4)} of a $${summary.maxUsd.toFixed(2)} limit`, ""];
  if (summary.void) out.push(`RUN VOID: ${summary.voidReason}`, "");
  if (summary.stoppedForSpend) out.push(`STOPPED: spend passed the $${summary.maxUsd.toFixed(2)} limit; the tasks not called have no row. Raise --max-usd and run again on the same folder to finish.`, "");
  const head = ["set", "family", "pass/total", "n/a", "no key", "lost", "moved keys", "median ms", "p95 ms", "usd", "errors"];
  const line = (set: string, family: string, g: Group) => [set, family, `${g.pass}/${g.total}`, String(g.notApplicable), String(g.noKey), String(g.lost), g.movedKeys ? `${g.movedKeys} (${g.movedKeyMisses} missed)` : "-", String(g.medianMs ?? "-"), String(g.p95Ms ?? "-"), g.usd.toFixed(4), errorText(g)];
  const body: string[][] = [head];
  for (const s of summary.sets) {
    if (!s.all) continue;
    body.push(line(s.id, "(all)", s.all));
    const families = Object.entries(s.families);
    if (families.length > 1) for (const [family, g] of families) body.push(line("", family, g));
  }
  if (body.length > 1) out.push(...columns(body), "");
  for (const s of summary.sets) {
    const took = s.wallMs === null ? "" : `, ${seconds(s.wallMs)}`;
    if (s.status === "not-run") out.push(`${s.id}: not run. ${s.reason ?? ""}`);
    else out.push(`${s.id}: ${s.status === "partial" ? "partly run" : "run"}${took}. ${s.notes.join(" ")}`.trimEnd());
  }
  out.push("");
  if (summary.misses.length) {
    out.push("Not passed, with the script's reason:");
    out.push(...columns(summary.misses.map((m) => [`  ${m.set}`, m.taskId, m.verdict, `${m.reason ?? ""}${m.keyMoved ? " [key moved]" : ""}`])));
  } else if (body.length === 1) out.push("No task ran, so nothing was checked.");
  else out.push("Every task passed.");
  return `${out.join("\n")}\n`;
}

export type Flip = { readonly set: SetId; readonly taskId: string; readonly before: string; readonly after: string; readonly reason: string | null };

/** What changed since an earlier run, task by task: verdicts that flipped, and tasks only one of the two runs has. */
export function compare(before: readonly QuickRow[], after: readonly QuickRow[]): { readonly flips: readonly Flip[]; readonly text: string } {
  const key = (r: QuickRow) => `${r.set}\n${r.taskId}`;
  const old = new Map(before.map((r) => [key(r), r]));
  const now = new Map(after.map((r) => [key(r), r]));
  const flips: Flip[] = [];
  for (const r of sortRows(after)) {
    const was = old.get(key(r));
    if (!was) flips.push({ set: r.set, taskId: r.taskId, before: "absent", after: r.verdict, reason: r.reason });
    else if (was.verdict !== r.verdict) flips.push({ set: r.set, taskId: r.taskId, before: was.verdict, after: r.verdict, reason: r.reason ?? was.reason });
  }
  for (const r of sortRows(before)) if (!now.has(key(r))) flips.push({ set: r.set, taskId: r.taskId, before: r.verdict, after: "absent", reason: null });
  const of = (a: string, b: string) => flips.filter((f) => f.before === a && f.after === b).length;
  const both = sortRows(after).filter((r) => old.has(key(r)));
  const lines = [
    `Compared with the earlier run: ${both.length} tasks in both, ${of("miss", "pass")} now pass that missed, ${of("pass", "miss")} now miss that passed, ${flips.length - of("miss", "pass") - of("pass", "miss")} other changes.`,
    ...columns(flips.map((f) => [`  ${f.set}`, f.taskId, `${f.before} -> ${f.after}`, f.reason ?? ""])),
  ];
  return { flips, text: `${lines.join("\n")}\n` };
}
