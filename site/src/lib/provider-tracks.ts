import { z } from "zod";
import extraction from "@/data/provider-tracks/extraction.json";
import extractionHard from "@/data/provider-tracks/extraction-hard.json";
import fidelity from "@/data/provider-tracks/fidelity.json";
import freshness from "@/data/provider-tracks/freshness.json";
import rendering from "@/data/provider-tracks/rendering.json";
import speed from "@/data/provider-tracks/speed.json";

/**
 * The provider tracks: probes of the API itself, one call per fixture page, each response checked by script.
 * Copied unchanged from handoffs/new-tracks/<probe>/summary.json (HOME-1246; campaigns 20261130a, 20261202a and
 * 20261202b, v3-tracks 52e27fc and 4c162d2). scripts/campaigns.mts turns them into tracks of data/campaigns/v3.json.
 */

const passCount = z.object({ pass: z.number().int(), total: z.number().int() });
const cacheCount = z.object({ fresh: z.number().int(), stale: z.number().int(), other: z.number().int(), pairs: z.number().int() });
export const probeSchema = z.object({
  probe: z.enum(["speed", "rendering", "fidelity", "freshness", "extraction-hard", "extraction"]),
  campaign: z.string().regex(/^\d{8}([a-z]|-[a-z0-9-]+)?$/),
  tasks: z.number().int(),
  eligible: z.number().int(),
  excludedWindows: z.number().int(),
  providers: z.array(
    z.object({
      provider: z.string(),
      status: z.literal("ranked"),
      calls: z.number().int(),
      ok: z.number().int(),
      pass: z.number().int(),
      passRate: z.number(),
      errors: z.record(z.string(), z.number().int()),
      p50Ms: z.number(),
      p95Ms: z.number(),
      usdPer1k: z.number(),
      costBasis: z.enum(["reported", "list-price", "reported+list-price"]),
      families: z.record(z.string(), passCount),
      freshness: z.object({ "provider-default": cacheCount, matrix: cacheCount }).optional(),
    }),
  ),
  leftOut: z.array(z.object({ provider: z.string(), reason: z.string() })),
  /** Only on a file in data/addons/: this run used rebuilt pages, its own checker and another machine. Each part is a plain sentence. */
  separateRun: z.object({ date: z.string(), pages: z.string().min(1), checker: z.string().min(1), client: z.string().min(1), changed: z.string().min(1).nullable().default(null) }).optional(),
});

export type Probe = z.infer<typeof probeSchema>;

export const probes: readonly Probe[] = [speed, rendering, fidelity, freshness, extraction, extractionHard].map((p) => probeSchema.parse(p));
