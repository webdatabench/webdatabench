import { z } from "zod";
import raw from "@/data/v3.json";

/**
 * The v3 scrape campaign, as written by `node scripts/v3-site-data.mjs results/wb-v3-<campaign>-<phase>` from the
 * report of `npm run v3 -- report`. `summary` is summary-v3.json unchanged (measure/v3.ts `summarizeV3`); the rest is
 * the frozen design, settings matrix and run facts. scripts/campaigns.mts turns it into data/campaigns/v3.json, which
 * the pages read.
 */

const PHASES = ["pilot", "core"] as const;
const LABELS = ["static", "js", "protected"] as const;
const FIELD_KINDS = ["text", "identifier", "date", "text-set"] as const;
const EXCLUSIONS = ["unstable", "page-lag", "reference-unavailable", "oracle-unavailable", "window-interrupted"] as const;

/** A bootstrap interval; both ends are null when the label or score has none. */
const interval = z.tuple([z.number().nullable(), z.number().nullable()]);
const score = z.object({ successes: z.number(), tasks: z.number(), rate: z.number().nullable() });
const clustered = score.extend({ operatorCi: interval, platformCi: interval });
const gap = z.object({
  provider: z.string(),
  leader: z.string(),
  difference: z.number().nullable(),
  operatorCi: interval,
  platformCi: interval,
  verdict: z.enum(["resolved", "unresolved difference", "resolved under operator clusters only"]),
});
const breakdown = z.object({ total: z.number(), bySource: z.record(z.string(), z.number()), byLabel: z.record(z.string(), z.number()) });
const counts = z.record(z.string(), z.number());

/**
 * A provider the report scores nowhere because its run hit a billing refusal (measure/v3.ts `notRankedSchema`, plus
 * the eligible tasks it finished before the stop). Its attempts stay in the rows; none counts toward a score.
 */
const notRanked = z.object({
  provider: z.string(),
  kind: z.literal("billing-stop"),
  status: z.literal(402),
  firstRefusalAt: z.iso.datetime(),
  refusedCalls: z.number(),
  finishedTaskIds: z.array(z.string()),
  finishedEligible: z.number(),
  of: z.number(),
});
/** A provider the frozen budget worksheet ruled out before any call (measure/v3.ts `notRunSchema`). */
const notRun = z.object({ provider: z.string(), reason: z.string(), balance: z.string().nullable(), worstCasePerCall: z.string().nullable() });

const summarySchema = z.object({
  campaign: z.string(),
  // measure/v3.ts writes null for rows files older than these fields; the site needs them, so a stale summary fails here.
  phase: z.enum(PHASES),
  frozenCore: z.number(),
  eligible: z.object({ tasks: z.number(), operatorClusters: z.number(), platformClusters: z.number() }),
  gate85: z.object({ eligibleShare: z.number(), pass: z.boolean() }),
  providers: z.object({ complete: z.array(z.string()), incomplete: z.array(z.object({ provider: z.string(), ran: z.number(), of: z.number() })) }),
  headline: z.array(
    z.object({
      provider: z.string(),
      allFields: clustered,
      fieldAccuracy: clustered,
      byKind: z.object({ text: score, identifier: score, date: score, "text-set": score }),
      staleContent: z.number(),
      inResponse: z.object({ allFields: score, fields: score }),
      tier: z.enum(["top", "below"]),
    }),
  ),
  leader: z.string().nullable(),
  gaps: z.array(gap),
  labels: z.array(
    z.object({
      label: z.enum(LABELS),
      view: z.object({
        tasks: z.number(),
        operators: z.number(),
        stacks: z.array(z.string()),
        largestOperator: z.object({ operator: z.string(), tasks: z.number(), share: z.number() }).nullable(),
        passes: z.boolean(),
      }),
      platforms: z.number(),
      labelDriftLeftOut: z.number(),
      inference: z.enum(["intervals", "counts-only"]),
      providers: z.array(clustered.extend({ provider: z.string() })),
      gaps: z.array(gap),
      spread: z.object({ value: z.number().nullable(), operatorCi: interval, platformCi: interval }),
    }),
  ),
  exclusions: z.object({
    windows: z.array(breakdown.extend({ category: z.enum(EXCLUSIONS) })),
    labelDrift: breakdown,
    staleContent: breakdown.extend({ byProvider: counts }),
  }),
  controls: z.array(
    z.object({
      control: z.enum(["no-tool", "correct-page"]),
      admitted: z.number(),
      valid: z.number(),
      excluded: counts,
      missing: z.number(),
      score,
      bothValid: score,
      gate: z.object({ comparator: z.enum([">=", "<="]), threshold: z.number(), meets: z.boolean(), everyTaskValid: z.boolean() }),
      onEligible: score,
    }),
  ),
  freeze: z.object({
    replacements: z.array(
      z.object({ set: z.enum(["core", "pilot"]), stratum: z.string(), dropped: z.string(), reason: z.string(), replacement: z.object({ entity: z.string(), taskId: z.string() }).nullable() }),
    ),
    replacedFields: z.array(z.object({ taskId: z.string(), replaced: z.array(z.object({ from: z.string(), to: z.string() })) })),
  }),
  notRanked: z.array(notRanked),
  notRun: z.array(notRun),
  fairness: z.lazy(() => fairness),
});

/**
 * v3.1's two modes and two lanes (measure/v3-fair.ts summarizeFairness). Raw mode: the harness calls the provider on
 * the page URL and checks the response holds all the live key values, no model. Agent mode: the model reads that same
 * response, scored as the mean of its runs. The default lane is each API's defaults; the recommended lane adds the
 * provider's own documented settings.
 */
const LANES = ["default", "recommended"] as const;
/** Complete when the lane covered every task it should have; an incomplete lane is never ranked (measure/v3-fair.ts). */
const entryStatus = z.discriminatedUnion("kind", [z.object({ kind: z.literal("complete") }), z.object({ kind: z.literal("incomplete"), reason: z.string() })]);
const fairnessEntry = z.object({
  provider: z.string(),
  lane: z.enum(LANES),
  status: entryStatus,
  agentStatus: entryStatus,
  raw: score,
  agent: z.object({ mean: z.number().nullable(), runs: z.array(z.object({ seed: z.number(), score })), min: z.number().nullable(), max: z.number().nullable(), sd: z.number().nullable() }),
  latency: z.object({ calls: z.number(), p50Ms: z.number().nullable(), p95Ms: z.number().nullable() }),
  errors: z.object({ calls: z.number(), failed: z.number(), rate: z.number().nullable() }),
  cost: z.object({ rawUsd: z.number().nullable(), totalUsd: z.number().nullable(), perSolvedRaw: z.number().nullable(), perSolvedAgent: z.number().nullable() }),
});
const laneScore = clustered.extend({ provider: z.string() });
const rankedLaneScore = laneScore.extend({ tier: z.enum(["top", "below"]), gap: gap.nullable() });
const fairness = z.object({
  eligibleTasks: z.number(),
  rawTasks: z.number(),
  agentRuns: z.number(),
  entries: z.array(fairnessEntry),
  lanes: z.array(z.object({ lane: z.enum(LANES), raw: z.array(rankedLaneScore), agent: z.array(rankedLaneScore) })),
  priorCores: z.array(z.object({ campaign: z.string(), sharedTasks: z.number() })),
});
/** A provider rerun in a derived campaign on the same tasks (scripts/v3-site-data.mjs); it replaces that provider's first-run row. */
const rerun = z.object({
  provider: z.string(),
  campaign: z.string(),
  runId: z.string(),
  firstWindowAt: z.iso.datetime(),
  lastWindowAt: z.iso.datetime(),
  notes: z.array(z.string()),
  entry: fairnessEntry,
  raw: laneScore,
  agent: laneScore,
});

export const rerunSchema = rerun;
export type V3Rerun = z.infer<typeof rerun>;

/**
 * A provider the campaign never scored, run later on the same frozen tasks (scripts/v3-site-data.mjs --addon). It holds
 * everything a rerun does, plus its recommended lane, how many tasks counted and how the agent's model was reached.
 */
export const addonRunSchema = rerun.extend({
  modelBackend: z.string(),
  fidelity: z.looseObject({ pass: z.boolean(), modelBackend: z.string() }).nullable(),
  eligibleTasks: z.number().int(),
  lanes: z.array(z.object({ lane: z.enum(LANES), raw: laneScore.nullable(), agent: laneScore.nullable() })),
  recommended: z.object({ request: z.record(z.string(), z.unknown()), why: z.string(), ran: z.boolean() }).nullable(),
});
export type V3AddonRun = z.infer<typeof addonRunSchema>;

const setting = z.object({ sent: z.boolean(), note: z.string() });
const settingsRow = z.object({
  lane: z.object({ value: z.literal("default"), note: z.string() }),
  jsRendering: setting,
  antiBot: setting,
  contentFilter: setting,
  cache: z.object({ kind: z.enum(["off", "not-settable"]), note: z.string() }),
  location: z.object({ kind: z.enum(["country", "not-settable"]), country: z.string().optional(), note: z.string() }),
  maxCallUsd: z.object({ usd: z.number(), note: z.string() }),
  sources: z.array(z.string()),
});

const labelCounts = z.object({ static: z.number(), js: z.number(), protected: z.number() });
const taskSet = z.object({ tasks: z.number(), byLabel: z.record(z.enum(LABELS), z.number()), bySource: counts });

export const v3Schema = z.object({
  formatVersion: z.literal(1),
  campaign: z.string(),
  phase: z.enum(PHASES),
  runId: z.string(),
  seed: z.string(),
  inputs: z.object({ summarySha256: z.string(), manifestSha256: z.string(), freezeManifestSha256: z.string(), settingsMatrixSha256: z.string() }),
  run: z.object({
    firstWindowAt: z.string(),
    lastWindowAt: z.string(),
    /** Stretches of windows with no pause over an hour; a stopped and resumed run has more than one. */
    sessions: z.array(z.object({ from: z.iso.datetime(), to: z.iso.datetime(), tasks: z.number() })).min(1),
    windows: z.object({ providers: z.number(), controls: z.number() }),
    oracleFetches: z.number(),
    referenceRenders: z.number(),
  }),
  limits: z.object({ taskDeadlineMs: z.number(), providerCalls: z.number(), modelTurns: z.number(), readingBudgetBytes: z.number() }),
  model: z.string(),
  design: z.object({
    frozenAt: z.string(),
    fieldsPerTask: z.array(z.number()),
    /** Tasks in the frozen core; the core that ran can be smaller when the controls admit only part of it. */
    frozenTasks: z.number(),
    core: taskSet,
    pilot: taskSet,
    /** The core task file the run used: the frozen core, or its preregistered repair after a failed controls round. */
    coreFile: z.string(),
    /** The repair round, when the first controls round failed a gate: the tasks it dropped and why, and how many it drew in. */
    controlsRepair: z.object({ dropped: z.array(z.object({ taskId: z.string(), reason: z.string() })).min(1), replaced: z.number() }).nullable(),
    sources: z.array(
      z.object({
        source: z.string(),
        coreTasks: z.number(),
        pilotTasks: z.number(),
        operators: z.number(),
        labels: labelCounts,
        fields: z.array(z.object({ name: z.string(), kind: z.enum(FIELD_KINDS) })),
        examplePage: z.string(),
        keyHosts: z.array(z.string()),
      }),
    ),
  }),
  v2: z.object({ tasks: z.number(), families: counts, fieldsPerTask: z.array(z.number()), sites: z.number() }),
  settingsRule: z.string(),
  providers: z.array(
    z.discriminatedUnion("status", [
      z.object({ id: z.string(), name: z.string(), status: z.literal("run"), settings: settingsRow }),
      z.object({ id: z.string(), name: z.string(), status: z.literal("run-later"), settings: settingsRow }),
      z.object({ id: z.string(), name: z.string(), status: z.literal("not-ranked") }),
      z.object({ id: z.string(), name: z.string(), status: z.literal("not-run") }),
    ]),
  ),
  summary: summarySchema,
  rerun: rerun.nullable(),
  addons: z.array(addonRunSchema).default([]),
  recommended: z.array(z.object({ provider: z.string(), request: z.record(z.string(), z.unknown()), why: z.string(), ran: z.boolean() })),
}).refine((d) => d.phase === d.summary.phase, { message: "the page's phase and the report summary's phase differ" });

export type V3 = z.infer<typeof v3Schema>;
export type V3Summary = V3["summary"];
export type V3Label = V3Summary["labels"][number];
export type V3Gap = z.infer<typeof gap>;
export type V3Interval = z.infer<typeof interval>;
export type V3Source = V3["design"]["sources"][number];
export type V3Provider = V3["providers"][number];
export type V3Settings = z.infer<typeof settingsRow>;
export type V3FairnessEntry = z.infer<typeof fairnessEntry>;

export const v3: V3 = v3Schema.parse(raw);

export const V3_RESULTS_DIR = `results/${v3.runId}`;

const names = new Map(v3.providers.map((p) => [p.id, p.name]));
export const providerName = (id: string): string => names.get(id) ?? id;

/** Sorted, alphabetical by display name: used wherever a list must not read as a ranking. */
export const byName = (ids: readonly string[]): string[] => [...ids].sort((a, b) => providerName(a).localeCompare(providerName(b), "en"));

export type BoardRow = {
  readonly id: string;
  readonly def: V3FairnessEntry;
  readonly rec: V3FairnessEntry | undefined;
  readonly rerun: boolean;
  /** The lane the bar shows: the better raw score of its complete lanes, the default on a tie; null when neither is complete. */
  readonly best: V3FairnessEntry | null;
  /** The settings behind the bar as a short label, or why the provider is not ranked. */
  readonly config: string;
};

/** A recommended request as the setting names that switch something on, e.g. "executeJS". */
const settingNames = (request: Record<string, unknown>): string => {
  const on = Object.entries(request).filter(([, v]) => v === true).map(([k]) => k);
  return (on.length ? on : Object.keys(request)).map((k) => k.split(".").at(-1)).join(", ");
};

/**
 * Every scored provider at its best documented config, the rerun's row in place of its first run, best first. Only a
 * complete raw lane can carry the bar, as only complete lanes are ranked in the report; a provider with none sorts last.
 */
export function boardRows(data: V3): BoardRow[] {
  const entries = data.summary.fairness.entries;
  const ids = [...new Set(entries.map((e) => e.provider)), ...(data.rerun ? [data.rerun.provider] : [])];
  const rate = (r: BoardRow): number => (r.best ? (r.best.raw.rate ?? 0) : -1);
  return ids
    .map((id): BoardRow => {
      const rerun = data.rerun?.provider === id;
      const def = rerun && data.rerun ? data.rerun.entry : entries.find((e) => e.provider === id && e.lane === "default");
      if (!def) throw new Error(`v3.json has no default-lane entry for ${id}`);
      const rec = rerun ? undefined : entries.find((e) => e.provider === id && e.lane === "recommended");
      const [first, ...rest] = [def, rec].filter((e): e is V3FairnessEntry => e?.status.kind === "complete");
      const best = rest.reduce((a, b) => ((b.raw.rate ?? 0) > (a.raw.rate ?? 0) ? b : a), first ?? null) ?? null;
      const request = data.recommended.find((r) => r.provider === id)?.request ?? {};
      // A rerun's setting is the first words of its settings note ("browserbase follows redirects: ..."), so the tag says what changed.
      const rerunSetting = rerun ? data.rerun?.notes[0]?.split(":")[0]?.replace(new RegExp(`^${id} `, "i"), "") : undefined;
      const config = best === null ? "not ranked: no complete lane" : best === rec ? `with ${settingNames(request)}` : rerun ? `${rerunSetting ?? "default settings"}, rerun` : "default settings";
      return { id, def, rec, rerun, best, config };
    })
    .sort((a, b) => rate(b) - rate(a) || providerName(a.id).localeCompare(providerName(b.id), "en"));
}

/**
 * A provider's exploratory tier within a ranked label, by the report's rule (measure/v3-report.ts): the label leader
 * and every provider whose gap to it is an unresolved difference are top; the rest are below.
 */
export function labelTier(label: V3Label, provider: string): "top" | "below" {
  const g = label.gaps.find((x) => x.provider === provider);
  return !g || g.verdict === "unresolved difference" ? "top" : "below";
}
