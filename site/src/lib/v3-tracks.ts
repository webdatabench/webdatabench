import { z } from "zod";
import crawl from "@/data/v3-tracks/crawl.json";
import documents from "@/data/v3-tracks/documents.json";
import map from "@/data/v3-tracks/map.json";
import mapRerun from "@/data/v3-tracks/map-contextdev-rerun.json";
import search from "@/data/v3-tracks/search.json";

/**
 * v3's search, documents, map and crawl tracks: the report summaries of campaign 20261128d, copied unchanged from
 * results/wb-v3t-<track>-20261128d-core/report/summary.json on the v3-tracks branch. Ranked providers are compared on
 * the tasks every one of them ran; a provider that was stopped is listed with the reason the run recorded. Context.dev
 * was rerun alone on Map (campaign 20261128e, results/wb-v3t-map-20261128e-core, v3-tracks d9f1f7a) on the same frozen
 * tasks; its rerun row replaces the stopped one.
 */

const rate = z.object({ successes: z.number().int(), rate: z.number().nullable() });
const providerRow = z.object({
  provider: z.string(),
  status: z.enum(["ranked", "not ranked"]),
  note: z.string().nullable(),
  tasks: z.number().int(),
  raw: rate,
  rawShared: rate.extend({ tasks: z.number().int() }).nullable(),
  agentShared: z.number().nullable(),
  latencyMs: z.object({ p50: z.number().nullable(), p95: z.number().nullable() }),
  errorRate: z.number().nullable(),
  calls: z.number().int(),
  usdPerSolvedRawTask: z.number().nullable(),
});
export const trackSchema = z.object({
  profile: z.literal("v3-tracks"),
  track: z.string().regex(/^[a-z][a-z0-9-]*$/),
  campaign: z.string().regex(/^\d{8}[a-z]?$/),
  runId: z.string(),
  frozenTasks: z.number().int(),
  eligibleTasks: z.number().int(),
  scoredTasks: z.number().int(),
  sharedTasks: z.number().int(),
  agentSharedRuns: z.number().int(),
  controls: z.object({ noTool: z.number(), correctPage: z.number(), dropped: z.number().int() }),
  providers: z.array(providerRow),
  leftOut: z.array(z.object({ provider: z.string(), reason: z.string() })),
});

type TrackSummary = z.infer<typeof trackSchema>;
type TrackProvider = TrackSummary["providers"][number];
/** A provider's row taken from a later rerun on the same frozen tasks. */
type Rerun = { campaign: string; runId: string };
export type V3Track = TrackSummary & { reruns: ReadonlyMap<string, Rerun> };

/** Replaces each provider stopped in `base` with its ranked row from `rerun`, a run of the same track on the same tasks. */
function withRerun(base: TrackSummary, rerun: TrackSummary): V3Track {
  if (rerun.track !== base.track || rerun.frozenTasks !== base.frozenTasks || rerun.sharedTasks !== base.sharedTasks) throw new Error(`${rerun.runId} doesn't rerun ${base.runId}'s tasks`);
  const reruns = new Map<string, Rerun>();
  const providers = base.providers.map((p) => {
    const again = rerun.providers.find((r) => r.provider === p.provider && r.status === "ranked");
    if (p.status === "ranked" || !again) return p;
    reruns.set(p.provider, { campaign: rerun.campaign, runId: rerun.runId });
    return again;
  });
  return { ...base, providers, reruns };
}

/** Every v3 track after Scrape. scripts/campaigns.mts turns each into rows of data/campaigns/v3.json. */
export const v3Tracks: readonly V3Track[] = [
  { ...trackSchema.parse(search), reruns: new Map() },
  { ...trackSchema.parse(documents), reruns: new Map() },
  withRerun(trackSchema.parse(map), trackSchema.parse(mapRerun)),
  { ...trackSchema.parse(crawl), reruns: new Map() },
];
