import { z } from "zod";

/**
 * One campaign file, as the site draws it and as /data/<id>.json serves it. Files live in src/data/campaigns/ and
 * every page reads them from there, so a new campaign is a new file. See src/data/campaigns/README.md.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const interval = z.tuple([z.number(), z.number()]);

/** Set when a provider's row was measured after the rest of its track, on the same frozen tasks. */
const laterRun = z.object({ campaign: z.string(), date: day, note: z.string() });

/**
 * Set when a row comes from a run of its own: the same kinds of page rebuilt, another checker, another machine. It is
 * not the same measurement as the rest of the track, so it has no rank and no tier. `pages`, `checker` and `client` each
 * say in plain words what differs. A provider can have several on one track, newest first, and then `changed` says what
 * changed since the run before.
 */
const separateRun = z.object({ campaign: z.string(), date: day, pages: z.string(), checker: z.string(), client: z.string(), changed: z.string().nullable().default(null) });

const rowFields = {
  provider: z.string(),
  /** The score, 0 to 1. Null only on a track ranked by time that has no pass rate. */
  rate: z.number().min(0).max(1),
  successes: z.number().nullable(),
  tasks: z.number().int(),
  /** The 95% interval on `rate`. Null when the run's report gives none. */
  ci: interval.nullable(),
  /** "below" when the gap to the best provider clears chance. Null when the run did not test the gap. */
  tier: z.enum(["top", "below"]).nullable(),
  /** US dollars, in the unit the track's `cost.label` names. */
  costUsd: z.number().nullable(),
  medianMs: z.number().nullable(),
  p95Ms: z.number().nullable(),
  /** Share of tasks whose raw API response already held every answer, before any model read it. */
  responseRate: z.number().nullable(),
  settings: z.string(),
  /** The same tasks under the settings the provider's own docs recommend, when that lane ran. */
  recommended: z.object({ rate: z.number(), ci: interval.nullable(), settings: z.string() }).nullable(),
  breakdown: z.array(z.object({ name: z.string(), pass: z.number().int(), total: z.number().int() })),
  laterRun: laterRun.nullable(),
  separateRun: separateRun.nullable().default(null),
};

/**
 * A provider's earlier run on the same frozen tasks, kept when a later run takes its place as the provider's row.
 * It is the row as it stood, with the day it ran and the campaign that logged it.
 */
const earlierRun = z.object({ ...rowFields, date: day, campaign: z.string() });

export const rowSchema = z.object({
  ...rowFields,
  /** The provider's earlier runs on this track, newest first. Set only on a later run of a provider that already had a row. */
  earlier: z.array(earlierRun).optional(),
});

const absent = z.object({ provider: z.string(), reason: z.string() });
const gapSchema = z.object({ provider: z.string(), reference: z.string(), difference: z.number(), ci: interval });

export const trackSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  /** The harness campaign this track's calls were logged under, such as 20261128d. */
  campaign: z.string(),
  runId: z.string(),
  date: day,
  tasks: z.number().int(),
  /** Which number ranks the rows: the pass rate, or the median call time when every provider passed everything. */
  rankBy: z.enum(["rate", "medianMs"]),
  scoreLabel: z.string(),
  scoreNote: z.string(),
  intervalNote: z.string(),
  cost: z.object({ label: z.string(), note: z.string() }),
  rows: z.array(rowSchema),
  /** Started but stopped before every shared task, so no score counts. */
  unranked: z.array(absent),
  /** Never called in this track. */
  notRun: z.array(absent),
  controls: z.array(z.object({ name: z.string(), rate: z.number() })),
  /** Gaps to the best provider whose 95% interval excludes zero. */
  gaps: z.array(gapSchema),
  notes: z.array(z.string()),
  /** Why no provider can be added to this track later. Null when one can. */
  closed: z.string().nullable().default(null),
});

/**
 * A run that has started and has no row yet: the provider, the tracks it is running, and a sentence the charts print.
 * It carries no score and no date. Delete the entry when the row lands.
 */
export const upcomingSchema = z.object({ provider: z.string(), tracks: z.array(z.string()).min(1), note: z.string() });

export const campaignSchema = z.object({
  format: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/),
  name: z.string(),
  /** One or two plain paragraphs the campaign page opens with. */
  about: z.array(z.string()).min(1),
  ranBy: z.object({ name: z.string(), url: z.url() }),
  model: z.string(),
  from: day,
  to: day,
  providers: z.array(z.object({ id: z.string(), name: z.string() })),
  tracks: z.array(trackSchema).min(1),
  /** The harness files this one was built from, as paths in the repository. */
  sources: z.array(z.string()),
  /** The runs whose rows were merged in from add-on files, oldest first. */
  addons: z.array(z.string()).default([]),
  /** Runs under way. The site fills this from src/data/site.json, so a campaign file rarely holds it. */
  upcoming: z.array(upcomingSchema).optional(),
});

/** src/data/site.json: which campaign the home and track pages show first and why, and the runs under way in each campaign. */
export const siteSchema = z.object({
  featured: z.string(),
  /** One sentence, printed wherever the order needs a reason. */
  featuredReason: z.string().optional(),
  upcoming: z.record(z.string(), z.array(upcomingSchema)).default({}),
});

/** Rows a later run adds to a campaign. Each is merged in marked as a later run, or as a separate run when it says so. */
export const addonSchema = z.object({
  format: z.literal(1),
  addsTo: z.string(),
  campaign: z.string(),
  date: day,
  note: z.string(),
  providers: z.array(z.object({ id: z.string(), name: z.string() })),
  tracks: z.array(
    z.object({
      id: z.string(),
      rows: z.array(rowSchema.omit({ laterRun: true })),
      notes: z.array(z.string()).default([]),
      /** Gaps from these rows to the best provider that rule out chance, when the run's report tests them. */
      gaps: z.array(gapSchema).optional(),
      /**
       * Set by a provider's rerun of a v2 track: every ranked provider's tier, and every gap that rules out chance, as
       * the run's build computed them. A rerun can take the lead, and then every gap is measured against it.
       */
      standing: z.object({ tiers: z.record(z.string(), z.enum(["top", "below"])), gaps: z.array(gapSchema) }).optional(),
    }),
  ),
  /** Its files, as paths in the repository. Listed with the campaign's own. */
  sources: z.array(z.string()).default([]),
});

export type Campaign = z.infer<typeof campaignSchema>;
export type CampaignTrack = z.infer<typeof trackSchema>;
export type Row = z.infer<typeof rowSchema>;
export type SeparateRun = z.infer<typeof separateRun>;
export type EarlierRun = z.infer<typeof earlierRun>;
export type Addon = z.infer<typeof addonSchema>;
export type Upcoming = z.infer<typeof upcomingSchema>;
