// The v3 recommended lane: each provider's own documented configuration for scraping one public page, next to the
// default lane (the frozen settings matrix). One file per provider in providers/v3-recommended/<id>.json, so a
// provider can propose a change to its own lane alone. The request is sent on top of the matrix row's location and
// cache settings; a provider whose docs recommend nothing beyond its defaults has an empty request, and its
// recommended lane is not run again, because it would repeat the default request.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { rowOf, rowWire, V3_PROVIDERS, type SettingsMatrix, type V3ProviderId } from "./matrix.ts";

export const V3_LANES = ["default", "recommended"] as const;
export type V3Lane = (typeof V3_LANES)[number];

export const RECOMMENDED_DIR = "providers/v3-recommended";
export const recommendedPath = (provider: V3ProviderId) => `${RECOMMENDED_DIR}/${provider}.json`;
/** The recommended-lane files a default (v3.2) freeze pins: the six providers v3.1 and v3.2 ran. */
export const RECOMMENDED_FILES = (["firecrawl", "contextdev", "linkup", "tinyfish", "browserbase", "string"] as const satisfies readonly V3ProviderId[]).map(recommendedPath);
/** The v3.3 add-on freeze pins every runnable provider's file, Spider's included. */
export const RECOMMENDED_FILES_V33 = V3_PROVIDERS.map(recommendedPath);
/** The recommended-lane files v3.1 froze. A campaign that froze all of them runs both lanes and 3 agent runs. */
export const RECOMMENDED_FILES_V31 = (["firecrawl", "contextdev", "linkup", "tinyfish", "browserbase", "string"] as const satisfies readonly V3ProviderId[]).map(recommendedPath);

/** Flattened request fields, as in the matrix: `a.b` for a nested body field. Header and query knobs aren't used. */
const wire = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/), z.union([z.string(), z.number(), z.boolean()]));

export const recommendedConfigSchema = z.object({
  provider: z.enum(V3_PROVIDERS),
  lane: z.literal("recommended"),
  /** Docs read on this date. */
  readAt: z.iso.date(),
  request: wire,
  maxCallUsd: z.object({ usd: z.number().positive(), note: z.string().min(1) }),
  why: z.string().min(1),
  /** Settings the docs recommend only in some cases, which a fixed lane can't send; listed so readers see them. */
  conditional: z.array(z.string().min(1)),
  sources: z.array(z.url()).min(1),
}).strict();
export type RecommendedConfig = z.infer<typeof recommendedConfigSchema> & { readonly sha256: string };

/** Whether the lane would send exactly the default request, so it is not run again. */
export const sameAsDefault = (c: Pick<RecommendedConfig, "request">) => Object.keys(c.request).length === 0;

/**
 * Parses one provider's file. A field the matrix row already sends (location, cache) may not be set again, so the
 * recommended lane never changes the harness settings both lanes share.
 */
export function parseRecommended(text: string, provider: V3ProviderId, matrix: SettingsMatrix): RecommendedConfig {
  const c = recommendedConfigSchema.parse(JSON.parse(text));
  if (c.provider !== provider) throw new Error(`${recommendedPath(provider)} names ${c.provider}`);
  const shared = Object.keys(rowWire(rowOf(matrix, provider)));
  const clash = Object.keys(c.request).filter((k) => shared.some((s) => s === k || s.startsWith(`${k}.`) || k.startsWith(`${s}.`)));
  if (clash.length) throw new Error(`${provider}: the recommended request sets matrix fields ${clash.join(", ")}`);
  return { ...c, sha256: createHash("sha256").update(text).digest("hex") };
}

/** The recommended configs a campaign froze, for the providers its matrix describes. */
export async function loadRecommended(repo: string, matrix: SettingsMatrix, inputs: Readonly<Record<string, string>>): Promise<Readonly<Partial<Record<V3ProviderId, RecommendedConfig>>>> {
  const frozen = V3_PROVIDERS.filter((p) => recommendedPath(p) in inputs && matrix.rows[p] !== undefined);
  const entries = await Promise.all(frozen.map(async (p) => [p, parseRecommended(await readFile(join(repo, recommendedPath(p)), "utf8"), p, matrix)] as const));
  return Object.fromEntries(entries);
}
