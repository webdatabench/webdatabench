// Turns calls.jsonl into one summary per track, in the shape OpenCore published
// (site/src/lib/provider-tracks.ts, probeSchema), plus a `separateRun` note on what differs.
import { isDeepStrictEqual } from 'node:util';
import { windowAt } from './check.ts';
import { FRESHNESS_WINDOWS, pagesOf, type ProbeName } from './pages.ts';
import type { ProbeProvider } from './providers.ts';
import type { CallRow } from './run.ts';

export interface SeparateRun { readonly date: string; readonly pages: string; readonly checker: string; readonly client: string }
interface PassCount { pass: number; total: number }
interface CacheCount { fresh: number; stale: number; other: number; pairs: number }
export interface ProbeSummary {
  readonly probe: ProbeName; readonly campaign: string; readonly tasks: number; readonly eligible: number; readonly excludedWindows: number;
  readonly providers: readonly {
    readonly provider: string; readonly status: 'ranked'; readonly calls: number; readonly ok: number; readonly pass: number; readonly passRate: number;
    readonly errors: Readonly<Record<string, number>>; readonly p50Ms: number; readonly p95Ms: number; readonly usdPer1k: number; readonly costBasis: string;
    readonly families: Readonly<Record<string, PassCount>>; readonly freshness?: Readonly<Record<'provider-default' | 'matrix', CacheCount>>;
  }[];
  readonly leftOut: readonly { readonly provider: string; readonly reason: string }[];
  readonly separateRun: SeparateRun;
}

/** Nearest rank, as in src/expansion/telemetry.ts. */
export function percentile(samples: readonly number[], q: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? 0;
}

/** Windows where a call crossed the ten-minute change, or ran on the wrong side of it, prove nothing and are left out whole. */
export function keptWindows(rows: readonly CallRow[]): { kept: CallRow[]; excluded: number } {
  const windows = [...new Set(rows.map(r => r.window))];
  const good = windows.filter(w => {
    const calls = rows.filter(r => r.window === w);
    const revisions = (when: string) => [...new Set(calls.filter(r => r.when === when).map(r => windowAt(Date.parse(r.startedAt))))];
    const [before, after] = [revisions('before'), revisions('after')];
    return calls.length === 4 && !calls.some(r => r.crossedBoundary) && before.length === 1 && after.length === 1 && after[0] === (before[0] ?? 0) + 1;
  }).slice(0, FRESHNESS_WINDOWS);
  return { kept: rows.filter(r => good.includes(r.window)), excluded: windows.length - good.length };
}

/** A pair is fresh when the later call has the new revision, stale when it has the earlier one. Anything else, a failed first call included, is other. */
export function cachePairs(rows: readonly CallRow[], setting: CallRow['setting']): CacheCount {
  const count: CacheCount = { fresh: 0, stale: 0, other: 0, pairs: 0 };
  for (const after of rows.filter(r => r.setting === setting && r.when === 'after')) {
    const before = rows.find(r => r.setting === setting && r.window === after.window && r.when === 'before');
    const current = windowAt(Date.parse(after.startedAt));
    count.pairs++;
    if (!before?.pass || after.outcome !== 'ok') count.other++;
    else if (after.revision === current) count.fresh++;
    else if (after.revision !== null && after.revision < current) count.stale++;
    else count.other++;
  }
  return count;
}

export function summarize(probe: ProbeName, campaign: string, provider: ProbeProvider, calls: readonly CallRow[], separateRun: SeparateRun): ProbeSummary {
  const planned = pagesOf(probe, campaign);
  const mine = calls.filter(c => c.probe === probe && c.provider === provider.id);
  const { kept: rows, excluded } = probe === 'freshness' ? keptWindows(mine) : { kept: mine, excluded: 0 };
  const head = { probe, campaign, tasks: planned.length, eligible: planned.length, excludedWindows: excluded };
  const refusal = mine.find(r => r.outcome === 'not-on-account');
  if (refusal) return { ...head, providers: [], leftOut: [{ provider: provider.id, reason: refusal.errorMessage ?? 'not on this account' }], separateRun };
  if (rows.length !== planned.length) throw new Error(`${probe}: ${rows.length} of ${planned.length} pages called`);
  if (probe !== 'freshness' && !isDeepStrictEqual(rows.map(r => r.id), planned.map(p => p.id))) throw new Error(`${probe}: calls do not match the page list`);
  const families: Record<string, PassCount> = {}, errors: Record<string, number> = {};
  for (const r of rows) {
    const f = (families[r.family] ??= { pass: 0, total: 0 });
    f.total++;
    if (r.pass) f.pass++;
    if (r.error) errors[r.error] = (errors[r.error] ?? 0) + 1;
  }
  const ok = rows.filter(r => r.outcome === 'ok'), timed = (ok.length ? ok : rows).map(r => r.ms), pass = rows.filter(r => r.pass).length;
  return {
    ...head,
    providers: [{
      provider: provider.id, status: 'ranked', calls: rows.length, ok: ok.length, pass, passRate: pass / rows.length, errors,
      p50Ms: percentile(timed, 0.5), p95Ms: percentile(timed, 0.95), usdPer1k: (rows.reduce((sum, r) => sum + r.usd, 0) / rows.length) * 1000, costBasis: provider.costBasis, families,
      ...(probe === 'freshness' ? { freshness: { 'provider-default': cachePairs(rows, 'provider-default'), matrix: cachePairs(rows, 'matrix') } } : {}),
    }],
    leftOut: [], separateRun,
  };
}
