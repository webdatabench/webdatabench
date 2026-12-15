// The frozen v3 provider settings matrix (results/campaign-v3/settings-matrix.json): one row per eligible
// provider. Parsed once at load; the scrape settings and the per-call bound every v3 request uses come from it.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { ProviderId, ScrapeSettings } from "../core/types.ts";
import { SCRAPE_SETTING_SUPPORT } from "../adapters/settings.ts";

/** Providers v3 can run. A campaign runs one only when its settings matrix has a row and its worksheet says run. */
export const V3_PROVIDERS = ["firecrawl", "contextdev", "linkup", "tinyfish", "browserbase", "string", "spider"] as const satisfies readonly ProviderId[];
export type V3ProviderId = (typeof V3_PROVIDERS)[number];
/**
 * Providers a matrix may describe: every runnable provider, plus ones documented for later that v3 never runs. Spider
 * became runnable for the later add-on run (worksheet v3.3); a campaign frozen with an earlier worksheet has no run
 * verdict for it, so it never runs there.
 */
export const MATRIX_PROVIDERS = [...V3_PROVIDERS, "scrapfly", "jina"] as const satisfies readonly ProviderId[];
export type MatrixProviderId = (typeof MATRIX_PROVIDERS)[number];

export const MATRIX_V3 = "results/campaign-v3/settings-matrix.json";
export const MATRIX_V32 = "results/campaign-v3/settings-matrix-v3.2.json";
export const MATRIX_PATH = new URL(`../../${MATRIX_V3}`, import.meta.url);

/** The settings matrix a frozen campaign was planned with: v3.2 for campaigns that froze it, the original before. */
export function matrixOf(manifest: { readonly inputs: Readonly<Record<string, string>> }): string {
  const found = [MATRIX_V32, MATRIX_V3].find((p) => p in manifest.inputs);
  if (!found) throw new Error("the freeze manifest lists no settings matrix");
  return found;
}

const note = z.string().min(1);
const wire = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
/** Rendering, anti-bot and content filtering are never turned on: the schema only admits `sent: false`. */
const neverSent = z.object({ sent: z.literal(false), note });
const row = z.object({
  provider: z.enum(MATRIX_PROVIDERS),
  lane: z.object({ value: z.literal("default"), note }),
  jsRendering: neverSent,
  antiBot: neverSent,
  contentFilter: neverSent,
  /** `min-age`: the API's freshest setting still allows indexed content up to `seconds` old. */
  cache: z.discriminatedUnion("kind", [z.object({ kind: z.literal("off"), wire, note }), z.object({ kind: z.literal("min-age"), seconds: z.number().int().positive(), wire, note }), z.object({ kind: z.literal("not-settable"), note })]),
  location: z.discriminatedUnion("kind", [z.object({ kind: z.literal("country"), country: z.literal("US"), wire, note }), z.object({ kind: z.literal("not-settable"), note })]),
  /** Set only where the API leaves redirects unfollowed by default; every other API follows them on its own. */
  redirects: z.object({ kind: z.literal("follow"), wire, note }).optional(),
  maxCallUsd: z.object({ usd: z.number().positive(), note }),
  sources: z.array(z.url()).min(1),
});
export type MatrixRow = z.infer<typeof row>;

const matrixSchema = z
  .object({ profile: z.literal("v3"), frozenAt: z.string(), rule: note, apiAllowanceRule: note, providers: z.array(row) })
  .refine((m) => m.providers.length > 0 && new Set(m.providers.map((r) => r.provider)).size === m.providers.length, "at most one row per provider");

export type SettingsMatrix = { readonly sha256: string; readonly rows: Readonly<Partial<Record<MatrixProviderId, MatrixRow>>> };

export function parseSettingsMatrix(text: string): SettingsMatrix {
  const parsed = matrixSchema.parse(JSON.parse(text));
  for (const r of parsed.providers) assertSupported(r);
  return { sha256: createHash("sha256").update(text).digest("hex"), rows: Object.fromEntries(parsed.providers.map((r) => [r.provider, r])) };
}

/** The provider's row; a provider the matrix doesn't describe can't run. */
export function rowOf(matrix: SettingsMatrix, provider: MatrixProviderId): MatrixRow {
  const r = matrix.rows[provider];
  if (!r) throw new Error(`the settings matrix has no row for ${provider}`);
  return r;
}

export async function loadSettingsMatrix(path: URL = MATRIX_PATH): Promise<SettingsMatrix> {
  return parseSettingsMatrix(await readFile(path, "utf8"));
}

/** A row may only claim a setting its adapter can send, and must claim every one it can. */
function assertSupported(r: MatrixRow): void {
  const support = SCRAPE_SETTING_SUPPORT[r.provider];
  if ((r.cache.kind !== "not-settable") !== support.cache) throw new Error(`${r.provider}: matrix cache ${r.cache.kind} disagrees with the adapter`);
  if ((r.location.kind === "country") !== support.location) throw new Error(`${r.provider}: matrix location ${r.location.kind} disagrees with the adapter`);
  if (r.redirects && !support.redirects) throw new Error(`${r.provider}: matrix follows redirects but the adapter can't send that`);
}

/** The settings a v3 call to this provider carries. */
export function settingsFromRow(r: MatrixRow): ScrapeSettings {
  return {
    location: r.location.kind === "country" ? { kind: "country", country: r.location.country } : { kind: "provider-default" },
    cache: r.cache.kind === "not-settable" ? { kind: "provider-default" } : { kind: "off" },
    ...(r.redirects ? { redirects: { kind: "follow" as const } } : {}),
  };
}

/** What a reader must know about this row beyond US location and cache off: settings that differ from that rule. */
export function settingsNotes(r: MatrixRow): string[] {
  return [...(r.redirects ? [`${r.provider} follows redirects: ${r.redirects.note}`] : []), ...(r.cache.kind === "min-age" ? [`${r.provider} cache is not fully off: ${r.cache.note}`] : [])];
}

/** The flattened request fields this row adds to the provider's default-lane request, and nothing else. */
export function rowWire(r: MatrixRow): Readonly<Record<string, string | number | boolean>> {
  return { ...(r.cache.kind === "not-settable" ? {} : r.cache.wire), ...(r.location.kind === "country" ? r.location.wire : {}), ...(r.redirects?.wire ?? {}) };
}
