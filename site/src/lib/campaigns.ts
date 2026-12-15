import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addonSchema, campaignSchema, type Addon, type Campaign, type CampaignTrack, type Row } from "@/lib/campaign-schema";
import { pct, seconds } from "@/lib/format";
import { trackInfo, TRACK_IDS } from "@/lib/tracks";

/**
 * Every campaign the site knows, read from src/data/campaigns/*.json at build time. Adding a file adds its page at
 * /<id>, its download at /data/<id>.json, its charts and its rows on each provider page. No code changes.
 */

const DIR = join(process.cwd(), "src/data/campaigns");

export const ranked = (track: CampaignTrack): Row[] => {
  const by = track.rankBy === "medianMs" ? (r: Row) => -(r.medianMs ?? Infinity) : (r: Row) => r.rate;
  return [...track.rows].sort((a, b) => by(b) - by(a) || a.provider.localeCompare(b.provider, "en"));
};

/** Puts an add-on's rows into its campaign, each marked as a later run, and drops those providers from "not run". */
export function withAddon(campaign: Campaign, addon: Addon): Campaign {
  const laterRun = { campaign: addon.campaign, date: addon.date, note: addon.note };
  const unknown = addon.tracks.find((t) => !campaign.tracks.some((c) => c.id === t.id));
  if (unknown) throw new Error(`Add-on ${addon.campaign} has a ${unknown.id} track, and ${campaign.id} does not.`);
  const names = new Map([...campaign.providers, ...addon.providers].map((p) => [p.id, p.name]));
  return {
    ...campaign,
    to: addon.date > campaign.to ? addon.date : campaign.to,
    providers: [...names].map(([id, name]) => ({ id, name })),
    tracks: campaign.tracks.map((track) => {
      const rows = addon.tracks.find((t) => t.id === track.id)?.rows ?? [];
      if (!rows.length) return track;
      const added = new Set(rows.map((r) => r.provider));
      const absent = (list: CampaignTrack["notRun"]) => list.filter((x) => !added.has(x.provider));
      return {
        ...track,
        rows: [...track.rows.filter((r) => !added.has(r.provider)), ...rows.map((r) => ({ ...r, laterRun }))],
        unranked: absent(track.unranked),
        notRun: absent(track.notRun),
      };
    }),
  };
}

function load(): Campaign[] {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
  const parsed = files.map((f): unknown => JSON.parse(readFileSync(join(DIR, f), "utf8")));
  const isAddon = (x: unknown): boolean => typeof x === "object" && x !== null && "addsTo" in x;
  const addons = parsed.filter(isAddon).map((x) => addonSchema.parse(x)).sort((a, b) => a.date.localeCompare(b.date));
  const campaigns = parsed.filter((x) => !isAddon(x)).map((x) => campaignSchema.parse(x));
  for (const a of addons) if (!campaigns.some((c) => c.id === a.addsTo)) throw new Error(`Add-on ${a.campaign} names campaign ${a.addsTo}, which has no file.`);
  return campaigns
    .map((c) => addons.filter((a) => a.addsTo === c.id).reduce(withAddon, c))
    .sort((a, b) => b.from.localeCompare(a.from));
}

/** Newest first. */
export const campaigns: readonly Campaign[] = load();
const [first] = campaigns;
if (!first) throw new Error("src/data/campaigns holds no campaign file.");
export const latest: Campaign = first;

export const campaignById = (id: string): Campaign | undefined => campaigns.find((c) => c.id === id);

/** Every track any campaign ran, in the site's order, then any new ones a later file brings. */
export const trackIds: readonly string[] = (() => {
  const seen = new Set(campaigns.flatMap((c) => c.tracks.map((t) => t.id)));
  return [...TRACK_IDS.filter((id) => seen.has(id)), ...[...seen].filter((id) => !TRACK_IDS.includes(id))];
})();

export const trackName = (id: string): string => trackInfo(id).name;
/** The name inside a sentence: "JavaScript rendering" keeps its capitals, "Search" becomes "search". */
export const trackNameInline = (id: string): string => {
  const name = trackName(id);
  return /^[A-Z][a-z]/.test(name) && !name.startsWith("JavaScript") ? name.charAt(0).toLowerCase() + name.slice(1) : name;
};

/** Each campaign's run of one track, newest first. */
export const runsOfTrack = (id: string): { campaign: Campaign; track: CampaignTrack }[] =>
  campaigns.flatMap((campaign) => campaign.tracks.filter((t) => t.id === id).map((track) => ({ campaign, track })));

export const providerSlug = (id: string): string => (({ contextdev: "context-dev", you: "you-com", brightdata: "bright-data" }) as Record<string, string>)[id] ?? id;

export type Provider = { id: string; name: string; slug: string };
const names = new Map([...campaigns].reverse().flatMap((c) => c.providers.map((p) => [p.id, p.name] as const)));
/** Alphabetical, so the list never reads as a ranking. */
export const providers: readonly Provider[] = [...names].map(([id, name]) => ({ id, name, slug: providerSlug(id) })).sort((a, b) => a.name.localeCompare(b.name, "en"));
export const providerName = (id: string): string => names.get(id) ?? id;
export const providerBySlug = (slug: string): Provider | undefined => providers.find((p) => p.slug === slug);

/** What one provider did on one track of one campaign. */
export type Standing =
  | { kind: "ranked"; row: Row; place: number; of: number; tied: boolean }
  | { kind: "unranked"; reason: string }
  | { kind: "not-run"; reason: string | null };

export function standing(track: CampaignTrack, provider: string): Standing {
  const rows = ranked(track);
  const row = rows.find((r) => r.provider === provider);
  if (row) {
    const value = (r: Row) => (track.rankBy === "medianMs" ? r.medianMs : r.rate);
    const ahead = rows.filter((r) => (track.rankBy === "medianMs" ? (value(r) ?? Infinity) < (value(row) ?? Infinity) : (value(r) ?? 0) > (value(row) ?? 0))).length;
    return { kind: "ranked", row, place: ahead + 1, of: rows.length, tied: rows.filter((r) => value(r) === value(row)).length > 1 };
  }
  const stopped = track.unranked.find((u) => u.provider === provider);
  if (stopped) return { kind: "unranked", reason: stopped.reason };
  return { kind: "not-run", reason: track.notRun.find((n) => n.provider === provider)?.reason ?? null };
}

/** The number a track is ranked by, as text. */
export const scoreText = (track: CampaignTrack, row: Row): string => (track.rankBy === "medianMs" ? (row.medianMs === null ? "no time" : seconds(row.medianMs)) : pct(row.rate));

/** True when a campaign scored this provider anywhere. */
export const ranIn = (campaign: Campaign, provider: string): boolean => campaign.tracks.some((t) => t.rows.some((r) => r.provider === provider));
