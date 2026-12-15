// Turns measured rows into each track's table: scores, intervals, the leader, gaps and tiers. measure/cli.ts builds
// the rows from stored responses; a later build that adds one provider (scripts/v2-spider-measure.mjs) reuses this
// with the published rows of everyone else.
import { canonicalUrl, normalizeText } from "../src/grade/index.ts";
import type { Task, ToolOutcome, Track } from "../src/core/types.ts";
import type { ReplayResult } from "./agent.ts";
import { TRACKS } from "./inputs.ts";
import { splitNativeTitle } from "./render.ts";
import { clusteredInterval, pairedGap, type Interval } from "./stats.ts";

export type Row = {
  track: Track;
  provider: string;
  taskId: string;
  site: string;
  family: string;
  core: boolean;
  retrieval: boolean | null;
  firstCallOk: boolean;
  bytes: number;
  answerOffset: number | null;
  coverage: number | null;
  noise: number | null;
  titles: { expected: number; returnedWithTitle: number; returnedNoTitle: number; exact: number; loose: number } | null;
  agent: ReplayResult | null;
};

/** Byte offset of the first line containing the key, or null. Used for scrape headings only. */
export function answerOffset(rendered: string, task: Task): number | null {
  const keys = task.expected.flatMap((f) => (f.kind === "text" ? f.accept : f.kind === "version" ? [f.value] : []));
  if (!keys.length) return null;
  let offset = 0;
  for (const line of rendered.split("\n")) {
    const hay = ` ${normalizeText(line)} `;
    if (keys.some((k) => hay.includes(` ${normalizeText(k)} `))) return offset;
    offset += Buffer.byteLength(line, "utf8") + 1;
  }
  return null;
}

const SEGMENTS = / \| | - | — /;
/** How many expected crawl pages came back, and how many carried the right native title. */
export function titleFidelity(task: Task, outcome: ToolOutcome): Row["titles"] {
  const records = task.expected.find((f) => f.kind === "text-set");
  if (!records || records.kind !== "text-set") return null;
  const pages = outcome.kind === "ok" && outcome.data.track === "crawl" ? outcome.data.pages : [];
  const returned = new Map(pages.map((p) => [canonicalUrl(p.url), splitNativeTitle(p.markdown).title]));
  const tally = { expected: records.items.length, returnedWithTitle: 0, returnedNoTitle: 0, exact: 0, loose: 0 };
  for (const item of records.items) {
    const split = item.indexOf(" | ");
    const url = canonicalUrl(item.slice(0, split));
    const expected = item.slice(split + 3);
    if (!returned.has(url)) continue;
    const got = returned.get(url) ?? null;
    if (got === null) {
      tally.returnedNoTitle++;
      continue;
    }
    tally.returnedWithTitle++;
    if (normalizeText(got) === normalizeText(expected)) tally.exact++;
    const first = expected.split(SEGMENTS)[0] ?? expected;
    if (` ${normalizeText(got)} `.includes(` ${normalizeText(first)} `)) tally.loose++;
  }
  return tally;
}

type Metric = { successes: number; tasks: number; rate: number | null; ci: Interval };
const metric = (rows: readonly { taskId: string; site: string; value: number }[]): Metric => {
  const successes = rows.reduce((s, r) => s + r.value, 0);
  return { successes, tasks: rows.length, rate: rows.length ? successes / rows.length : null, ci: clusteredInterval(rows) };
};
const meanMetric = (rows: readonly { taskId: string; site: string; value: number }[]) => ({
  pages: rows.length,
  mean: rows.length ? rows.reduce((s, r) => s + r.value, 0) / rows.length : null,
  ci: clusteredInterval(rows),
});
const median = (values: readonly number[]) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? null) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
};

/** What aggregation reads of one track's frozen inputs. measure/inputs.ts TrackData satisfies it. */
export type TrackInputs = {
  readonly tasks: ReadonlyMap<string, { readonly site: string }>;
  readonly core: readonly string[];
  readonly full: readonly string[];
  readonly coreProviders: readonly string[];
  readonly fullProviders: readonly string[];
  readonly none: ReadonlyMap<string, boolean>;
};
export type Measured = {
  readonly rows: readonly Row[];
  /** The correct-page control, scrape core only. */
  readonly control: readonly { readonly id: string; readonly site: string; readonly result: { readonly success: boolean } | null }[];
};

export function aggregate(inputs: Readonly<Record<Track, TrackInputs>>, measured: Measured, only: readonly Track[] = TRACKS) {
  const tracks = only.map((track) => {
    const t = inputs[track];
    const coreRows = measured.rows.filter((r) => r.track === track && r.core);
    const providers = t.coreProviders.map((provider) => {
      const rows = coreRows.filter((r) => r.provider === provider);
      const agentRows = rows.map((r) => ({ taskId: r.taskId, site: r.site, value: r.agent?.success ? 1 : 0 }));
      const retrievalRows = rows.flatMap((r) => (r.retrieval === null ? [] : [{ taskId: r.taskId, site: r.site, value: r.retrieval ? 1 : 0 }]));
      const agents = rows.flatMap((r) => (r.agent ? [r.agent] : []));
      const successes = agents.filter((a) => a.success);
      const spend = agents.reduce((s, a) => s + a.providerUsd + a.modelUsd, 0);
      const cov = rows.flatMap((r) => (r.coverage === null ? [] : [{ taskId: r.taskId, site: r.site, value: r.coverage }]));
      const noise = rows.flatMap((r) => (r.noise === null ? [] : [r.noise]));
      const titles = rows.flatMap((r) => (r.titles ? [r.titles] : []));
      const sum = (k: keyof NonNullable<Row["titles"]>) => titles.reduce((s, x) => s + x[k], 0);
      return {
        provider,
        agent: metric(agentRows),
        agentRows,
        retrieval: metric(retrievalRows),
        costPerSuccessUsd: successes.length ? spend / successes.length : null,
        medianMs: median(successes.map((a) => a.providerMs + a.modelMs)),
        coverage: track === "scrape" ? meanMetric(cov) : null,
        medianNoise: median(noise),
        medianBytes: median(rows.map((r) => r.bytes)),
        answerFound: track === "scrape" ? rows.filter((r) => r.answerOffset !== null).length : null,
        answerPast12k: track === "scrape" ? rows.filter((r) => r.answerOffset !== null && r.answerOffset > 12_000).length : null,
        titles: track === "crawl" ? { expected: sum("expected"), returnedWithTitle: sum("returnedWithTitle"), returnedNoTitle: sum("returnedNoTitle"), exact: sum("exact"), loose: sum("loose") } : null,
        diagnostics: {
          parseFailures: agents.filter((a) => a.parse !== "answer").length,
          strictParseFailures: agents.filter((a) => !a.strictParse).length,
          readLimitHits: agents.filter((a) => a.hitReadLimit).length,
          argMismatches: agents.reduce((s, a) => s + a.argMismatches, 0),
          pagesRead: agents.reduce((s, a) => s + a.pagesRead, 0),
          agentPassRetrievalFail: rows.filter((r) => r.agent?.success && r.retrieval === false).map((r) => r.taskId),
        },
        tokens: { input: agents.reduce((s, a) => s + a.inputTokens, 0), output: agents.reduce((s, a) => s + a.outputTokens, 0), modelUsd: agents.reduce((s, a) => s + a.modelUsd, 0) },
      };
    });
    const ranked = [...providers].sort((a, b) => (b.agent.rate ?? 0) - (a.agent.rate ?? 0) || (a.costPerSuccessUsd ?? Infinity) - (b.costPerSuccessUsd ?? Infinity));
    const leader = ranked[0];
    const gaps = ranked.slice(1).map((p) => ({ provider: p.provider, reference: leader?.provider ?? "", ...pairedGap(p.agentRows, leader?.agentRows ?? []) }));
    const none = t.core.flatMap((id) => {
      const task = t.tasks.get(id);
      const success = t.none.get(id);
      return task && success !== undefined ? [{ taskId: id, site: task.site, value: success ? 1 : 0 }] : [];
    });
    const control = track === "scrape" ? measured.control.flatMap((c) => (c.result ? [{ taskId: c.id, site: c.site, value: c.result.success ? 1 : 0 }] : [])) : [];
    const full = t.fullProviders.map((provider) => {
      const rows = measured.rows.filter((r) => r.track === track && r.provider === provider);
      return {
        provider,
        tasks: rows.length,
        retrieval: metric(rows.flatMap((r) => (r.retrieval === null ? [] : [{ taskId: r.taskId, site: r.site, value: r.retrieval ? 1 : 0 }]))),
        coverage: track === "scrape" ? meanMetric(rows.flatMap((r) => (r.coverage === null ? [] : [{ taskId: r.taskId, site: r.site, value: r.coverage }]))) : null,
      };
    });
    return {
      track,
      coreTasks: t.core.length,
      coreSites: new Set(t.core.map((id) => t.tasks.get(id)?.site)).size,
      fullTasks: t.full.length,
      leader: leader?.provider ?? null,
      providers: providers.map(({ agentRows: _rows, ...p }) => ({
        ...p,
        tier: p.provider === leader?.provider || gaps.some((g) => g.provider === p.provider && !g.resolved) ? "top" : "below",
      })),
      gaps,
      controls: { none: metric(none), correctPage: track === "scrape" ? metric(control) : null },
      full,
    };
  });
  return tracks;
}
