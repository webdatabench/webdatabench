// v3 provider budgets: wallet limits and floors from results/campaign-v3/budget-worksheet.md, per-call bounds from
// the settings matrix, spend from the shared per-provider wallet ledger (wallet.ts), which every v3 campaign and the
// pilot reserve against under one lock. Each run's calls.jsonl keeps its own signed events as the audit record.
// A provider that can't fund a phase's worst case is not run.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { adapters } from "../adapters/index.ts";
import type { ProviderId } from "../core/types.ts";
import type { ProviderApiLedger } from "./attempt.ts";
import { sameAsDefault, type RecommendedConfig, type V3Lane } from "./lanes.ts";
import { V3_PROVIDERS, type SettingsMatrix, type V3ProviderId } from "./matrix.ts";
import { V3_LIMITS, V3_RUN_PREFIX } from "./profile.ts";
import { readWallet, reserveWallet, settleWallet, walletCanFund } from "./wallet.ts";

/** Pilot repair allowance: one rerun of at most 10 pilot tasks (plan: Budget). */
export const REPAIR_TASKS = 10;
/** The minimum viable core the pilot must leave funded (plan: Budget). */
export const MIN_CORE_TASKS = 40;

const DISPLAY: Readonly<Record<V3ProviderId, string>> = { firecrawl: "Firecrawl", contextdev: "Context.dev", linkup: "Linkup", tinyfish: "TinyFish", browserbase: "Browserbase", string: "String", spider: "Spider" };

/** What a wallet counts, and how a call is charged against it. */
export type Wallet =
  | { readonly kind: "credits"; readonly usable: number; readonly perCall: number }
  | { readonly kind: "usd"; readonly usable: number; readonly perCall: number }
  /** Each physical call uses one request of the wallet, whatever it bills (TinyFish's daily grant, Browserbase). */
  | { readonly kind: "requests"; readonly usable: number }
  | { readonly kind: "unknown"; readonly note: string };

export type WorksheetRow = {
  readonly provider: V3ProviderId;
  readonly balance: string;
  readonly floor: string;
  readonly usable: string;
  readonly worstPerCall: string;
  readonly verdict: string;
  readonly wallet: Wallet;
  /** Worst-case calls the wallet funds above its 5% floor; null when the balance is not exposed. */
  readonly usableCalls: number | null;
};

const number = (s: string) => Number(s.replace(/,/g, ""));

function walletOf(usable: string, worst: string): Wallet {
  const u = usable.trim();
  const w = worst.trim();
  if (/^unknown\b/i.test(u)) return { kind: "unknown", note: "the provider exposes no balance" };
  const usd = /^\$([\d,.]+)$/.exec(u);
  const count = /^(?:about |at most )?([\d,]+)\b/.exec(u);
  const credits = /^([\d,.]+) credits?\b/.exec(w);
  const usdPerCall = /^\$([\d,.]+)/.exec(w);
  const request = /^1 request\b/.exec(w);
  if (usd && usdPerCall) return { kind: "usd", usable: number(usd[1] ?? ""), perCall: number(usdPerCall[1] ?? "") };
  if (count && credits) return { kind: "credits", usable: number(count[1] ?? ""), perCall: number(credits[1] ?? "") };
  // A count of requests with a per-request price (TinyFish: $0 per Fetch URL) or a request bound (Browserbase).
  if (count && (request || usdPerCall)) return { kind: "requests", usable: number(count[1] ?? "") };
  throw new Error(`worksheet: can't read usable ${JSON.stringify(usable)} with worst case ${JSON.stringify(worst)}`);
}

const usableCalls = (w: Wallet): number | null => {
  switch (w.kind) {
    case "credits":
    case "usd":
      return Math.floor(w.usable / w.perCall + 1e-9);
    case "requests":
      return Math.floor(w.usable);
    case "unknown":
      return null;
    default: {
      const _exhaustive: never = w;
      return _exhaustive;
    }
  }
};

/** Reads the worksheet's provider table for every eligible provider. Each must have a `run` verdict. */
/** The worksheet's runnable providers: each v3 provider whose row says run. A provider with no such row doesn't run. */
export function parseWorksheet(markdown: string): Readonly<Partial<Record<V3ProviderId, WorksheetRow>>> {
  const rows = markdown.split("\n").filter((l) => l.startsWith("| ")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
  const header = rows[0] ?? [];
  const col = (name: string) => {
    const i = header.findIndex((h) => h.toLowerCase().startsWith(name));
    if (i < 0) throw new Error(`worksheet has no ${name} column`);
    return i;
  };
  const c = { provider: col("provider"), balance: col("balance"), floor: col("5% floor"), usable: col("usable"), worst: col("worst case"), verdict: col("verdict") };
  const out = Object.fromEntries(
    V3_PROVIDERS.flatMap((provider) => {
      const row = rows.find((r) => r[c.provider] === DISPLAY[provider]);
      const verdict = row?.[c.verdict] ?? "";
      if (!row || !/^run\b/.test(verdict)) return [];
      const wallet = walletOf(row[c.usable] ?? "", row[c.worst] ?? "");
      const parsed: WorksheetRow = { provider, balance: row[c.balance] ?? "", floor: row[c.floor] ?? "", usable: row[c.usable] ?? "", worstPerCall: row[c.worst] ?? "", verdict, wallet, usableCalls: usableCalls(wallet) };
      return [[provider, parsed]];
    }),
  );
  if (Object.keys(out).length === 0) throw new Error("worksheet: no provider has a run verdict");
  return z.partialRecord(z.enum(V3_PROVIDERS), z.custom<WorksheetRow>()).parse(out);
}

/** A provider the worksheet's affordability table rules out of v3, with the table's own words. */
export type NotRunRow = { readonly provider: ProviderId; readonly reason: string; readonly balance: string | null; readonly worstCasePerCall: string | null };

/** The provider id a worksheet name stands for: the id itself, the adapter's display name, or its first word ("Jina"). */
function providerIdOf(name: string): ProviderId {
  const hit = Object.values(adapters).find((a) => a.id === name.toLowerCase() || a.displayName === name || a.displayName.startsWith(`${name} `));
  if (!hit) throw new Error(`worksheet names an unknown provider: ${name}`);
  return hit.id;
}

/**
 * The `not run` rows of the worksheet's first table (the affordability table, header `| Provider | Balance |`), in
 * table order. The reason drops the `not run:` prefix; an empty cell is null.
 */
export function parseNotRun(markdown: string): NotRunRow[] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((l) => /^\| Provider \| Balance \|/.test(l));
  if (start < 0) throw new Error("worksheet has no affordability table");
  const cells = (l: string) => l.split("|").slice(1, -1).map((c) => c.trim());
  const header = cells(lines[start] ?? "");
  const col = (name: string) => {
    const i = header.findIndex((h) => h.toLowerCase().startsWith(name));
    if (i < 0) throw new Error(`worksheet affordability table has no ${name} column`);
    return i;
  };
  const c = { provider: col("provider"), balance: col("balance"), worst: col("worst case"), verdict: col("verdict") };
  const body = lines.slice(start + 2);
  const end = body.findIndex((l) => !l.startsWith("|"));
  return (end < 0 ? body : body.slice(0, end)).map(cells).flatMap((row): NotRunRow[] => {
    const verdict = row[c.verdict] ?? "";
    if (!/^not run\b/i.test(verdict)) return [];
    const cell = (i: number) => row[i] || null;
    return [{ provider: providerIdOf(row[c.provider] ?? ""), reason: verdict.replace(/^not run:?\s*/i, ""), balance: cell(c.balance), worstCasePerCall: cell(c.worst) }];
  });
}

// ---------- The signed ledger ----------

const ledgerEvent = z.object({ kind: z.string(), provider: z.string(), billedUsd: z.number() }).passthrough();
export type LedgerTotals = { readonly signedUsd: number; readonly dispatches: number };

/**
 * Sums every v3 run's signed provider events: `provider-dispatch` reservations, `provider` settlements and the
 * `provider-unsent` refunds of reservations whose request was never sent. `dispatches` counts the requests sent.
 */
export async function readSignedLedger({ root, provider }: { root: string; provider: string }): Promise<LedgerTotals & { readonly byRun: Readonly<Record<string, LedgerTotals>> }> {
  const byRun: Record<string, LedgerTotals> = {};
  let signedUsd = 0;
  let dispatches = 0;
  for (const name of (await readdir(root)).filter((n) => n.startsWith(V3_RUN_PREFIX)).sort()) {
    let body: string;
    try {
      body = await readFile(join(root, name, "calls.jsonl"), "utf8");
    } catch (e) {
      if (e instanceof Error && "code" in e && e.code === "ENOENT") continue;
      throw e;
    }
    // Only committed (newline-terminated) records count, as in Storage.lines.
    const lines = body.slice(0, body.lastIndexOf("\n") + 1).split("\n").filter(Boolean);
    let usd = 0;
    let n = 0;
    for (const line of lines) {
      const e = ledgerEvent.parse(JSON.parse(line));
      if (e.provider !== provider || (e.kind !== "provider-dispatch" && e.kind !== "provider" && e.kind !== "provider-unsent")) continue;
      usd += e.billedUsd;
      if (e.kind === "provider-dispatch") n++;
      if (e.kind === "provider-unsent") n--;
    }
    byRun[name] = { signedUsd: usd, dispatches: n };
    signedUsd += usd;
    dispatches += n;
  }
  return { signedUsd, dispatches, byRun };
}

/**
 * A ProviderApiLedger on the shared wallet ledger: every reservation is checked against what every v3 campaign has
 * reserved and settled (the wallet's usable amount) and against this run's own total (`runCapUsd`, the phase's
 * reservation), atomically under the provider's lock. Request wallets never refund a dispatch.
 */
export function walletApiLedger({ root, provider, runId, wallet, maxCallUsd, usableUsd, runCapUsd, since = null }: { root: string; provider: V3ProviderId; runId: string; wallet: Wallet; maxCallUsd: number; usableUsd: number | null; runCapUsd: number; since?: string | null }): ProviderApiLedger {
  const limits = { usableUsd, runCapUsd, since };
  return {
    canFund: (usd) => walletCanFund({ root, provider, runId, usd, limits }),
    reserve: (usd, reservation) => reserveWallet({ root, provider, runId, usd, limits, ...(reservation === undefined ? {} : { id: reservation }) }),
    settle: async ({ reservedUsd, billedUsd, reservation }) => {
      const deltaUsd = wallet.kind === "requests" ? Math.max(0, Math.max(billedUsd, maxCallUsd) - reservedUsd) : billedUsd - reservedUsd;
      // A linked reservation is always closed, even at no change, so a later snapshot can tell finished calls from open ones.
      if (deltaUsd !== 0 || reservation !== undefined) await settleWallet({ root, provider, runId, deltaUsd, ...(reservation === undefined ? {} : { reserveId: reservation }) });
    },
    // Never sent: the whole reservation comes back, request wallets included, marked as unsent for the audit.
    release: ({ reservedUsd, reservation }) => settleWallet({ root, provider, runId, deltaUsd: -reservedUsd, unsent: true, ...(reservation === undefined ? {} : { reserveId: reservation }) }),
  };
}

// ---------- Phase reservations ----------

export type Phase = { readonly kind: "pilot"; readonly tasks: number } | { readonly kind: "pilot-repair"; readonly tasks: number } | { readonly kind: "core"; readonly tasks: number };

/** Worst-case USD a provider needs before the phase may start, and the cap its calls in the phase are held to. */
export function phaseNeed(phase: Phase, maxCallUsd: number): { readonly needUsd: number; readonly runCapUsd: number; readonly calls: { readonly run: number; readonly reservedAfter: number } } {
  const per = V3_LIMITS.physicalCallsPerTask;
  switch (phase.kind) {
    case "pilot": {
      // The pilot reserves its own calls, the 10-task repair allowance and the minimum core it must leave funded.
      const run = phase.tasks * per;
      const after = (REPAIR_TASKS + MIN_CORE_TASKS) * per;
      return { needUsd: (run + after) * maxCallUsd, runCapUsd: run * maxCallUsd, calls: { run, reservedAfter: after } };
    }
    case "pilot-repair": {
      const run = Math.min(phase.tasks, REPAIR_TASKS) * per;
      const after = MIN_CORE_TASKS * per;
      return { needUsd: (run + after) * maxCallUsd, runCapUsd: run * maxCallUsd, calls: { run, reservedAfter: after } };
    }
    case "core": {
      const run = phase.tasks * per;
      return { needUsd: run * maxCallUsd, runCapUsd: run * maxCallUsd, calls: { run, reservedAfter: 0 } };
    }
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
}

/** A lane a provider runs in a phase, with its per-call bound. */
export type LanePlan = { readonly lane: V3Lane; readonly maxCallUsd: number; readonly recommended: RecommendedConfig | null };

export type ProviderPlan =
  | { readonly kind: "run"; readonly provider: V3ProviderId; readonly runId: string; readonly lanes: readonly LanePlan[]; readonly maxCallUsd: number; readonly needUsd: number; readonly runCapUsd: number; readonly usableUsd: number | null; readonly spentUsd: number; readonly ownSpentUsd: number; readonly calls: ReturnType<typeof phaseNeed>["calls"]; readonly wallet: Wallet; readonly since: string | null }
  | { readonly kind: "not-run"; readonly provider: V3ProviderId; readonly reason: string; readonly needUsd: number; readonly availableUsd: number | null };

/**
 * Decides, before any call, which providers run a phase. A provider whose remaining usable amount (worksheet usable
 * minus everything every v3 campaign has reserved and settled in the shared wallet ledger) can't fund the phase's
 * worst case is `not run: balance`, never topped up. A provider with no exposed balance runs on the worksheet's
 * verdict, capped at the phase's own worst case. The plan is a snapshot: the per-call reservations, made under the
 * wallet lock, are what hold the floor when campaigns run at the same time.
 */
export async function planProviders({ root, runId, phase, worksheet, matrix, only, recommended, since = null, admitted = false }: { root: string; runId: string; phase: Phase; worksheet: Readonly<Partial<Record<V3ProviderId, WorksheetRow>>>; matrix: SettingsMatrix; only?: readonly V3ProviderId[]; recommended?: Readonly<Partial<Record<V3ProviderId, RecommendedConfig>>>; since?: string | null; /** A resumed run's saved roster: already admitted, so never dropped for balance here. */ admitted?: boolean }): Promise<ProviderPlan[]> {
  const plans: ProviderPlan[] = [];
  for (const provider of only ?? V3_PROVIDERS.filter((p) => matrix.rows[p] && worksheet[p])) {
    const row = matrix.rows[provider];
    const w = worksheet[provider];
    if (!row || !w) {
      plans.push({ kind: "not-run", provider, reason: !row ? "not run: no settings-matrix row" : "not run: the worksheet gives no run verdict", needUsd: 0, availableUsd: null });
      continue;
    }
    const maxCallUsd = row.maxCallUsd.usd;
    // The recommended lane runs only where it sends something the default lane doesn't.
    const rec = recommended?.[provider];
    const lanes: LanePlan[] = [{ lane: "default", maxCallUsd, recommended: null }, ...(rec && !sameAsDefault(rec) ? [{ lane: "recommended" as const, maxCallUsd: rec.maxCallUsd.usd, recommended: rec }] : [])];
    const totals = await readWallet({ root, provider, since });
    const spent = totals.spentUsd;
    const ownSpent = totals.byRunSince[runId] ?? 0;
    const usableUsd = w.usableCalls === null ? null : w.usableCalls * maxCallUsd;
    const needs = lanes.map((l) => phaseNeed(phase, l.maxCallUsd));
    const need = { needUsd: needs.reduce((s, n) => s + n.needUsd, 0), runCapUsd: needs.reduce((s, n) => s + n.runCapUsd, 0), calls: { run: needs.reduce((s, n) => s + n.calls.run, 0), reservedAfter: needs.reduce((s, n) => s + n.calls.reservedAfter, 0) } };
    // A resumed run's own spend since the snapshot is in both `spent` and its need, so it is added back.
    const available = usableUsd === null ? null : usableUsd - spent + ownSpent;
    if (!admitted && available !== null && available + 1e-9 < need.needUsd) {
      plans.push({ kind: "not-run", provider, reason: `not run: balance (needs $${need.needUsd.toFixed(4)} worst case, $${available.toFixed(4)} usable left)`, needUsd: need.needUsd, availableUsd: available });
      continue;
    }
    plans.push({ kind: "run", provider, runId, lanes, maxCallUsd, needUsd: need.needUsd, runCapUsd: need.runCapUsd, usableUsd, spentUsd: spent, ownSpentUsd: ownSpent, calls: need.calls, wallet: w.wallet, since });
  }
  return plans;
}

/**
 * The plan's ledger for one lane: the shared wallet under `root`, held to the plan's run cap (every lane's worst case
 * together, since both lanes reserve under the same run) and the wallet's usable amount.
 */
export function ledgerFor({ root, plan, lane = "default" }: { root: string; plan: Extract<ProviderPlan, { kind: "run" }>; lane?: V3Lane }): ProviderApiLedger {
  const l = plan.lanes.find((x) => x.lane === lane);
  if (!l) throw new Error(`${plan.provider} has no ${lane} lane in this plan`);
  return walletApiLedger({ root, provider: plan.provider, runId: plan.runId, wallet: plan.wallet, maxCallUsd: l.maxCallUsd, usableUsd: plan.usableUsd, runCapUsd: plan.runCapUsd, since: plan.since });
}

/**
 * The worksheet's `Measured at: <ISO time>` line: when its balances were read. Wallet spend before then is already in
 * those balances. Null for a worksheet without one (the original v3 worksheet counts every v3 spend).
 */
export function parseMeasuredAt(markdown: string): string | null {
  const m = /^Measured at: (\S+)\s*$/m.exec(markdown);
  if (!m?.[1]) return null;
  if (Number.isNaN(Date.parse(m[1]))) throw new Error(`worksheet: bad Measured at time ${m[1]}`);
  return m[1];
}
