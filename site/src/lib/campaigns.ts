import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addonSchema, campaignSchema, siteSchema, type Addon, type Campaign, type CampaignTrack, type EarlierRun, type Row, type SeparateRun, type Upcoming } from "@/lib/campaign-schema";
import { day, listText, pct, seconds } from "@/lib/format";
import { refuseQuickJson } from "@/lib/quick-guard";
import { trackInfo, TRACK_IDS } from "@/lib/tracks";

/**
 * Every campaign the site knows, read from src/data/campaigns/*.json at build time. Adding a file adds its page at
 * /<id>, its download at /data/<id>.json, its charts and its rows on each provider page. No code changes.
 */

const DIR = join(process.cwd(), "src/data/campaigns");

/** A row without a cost goes after one with a cost. Two of them are equal, and Infinity minus Infinity would not say so. */
const cheaperFirst = (a: Row, b: Row): number => (a.costUsd === b.costUsd ? 0 : (a.costUsd ?? Infinity) - (b.costUsd ?? Infinity));

/**
 * The rows that compare with each other, best first. Equal scores go by the lower cost, as in measure/aggregate.ts, then
 * by name. They still share a place: see `standing`. A row from a separate run is never among them.
 */
export const ranked = (track: CampaignTrack): Row[] => {
  const by = track.rankBy === "medianMs" ? (r: Row) => -(r.medianMs ?? Infinity) : (r: Row) => r.rate;
  return track.rows.filter((r) => !r.separateRun).sort((a, b) => by(b) - by(a) || cheaperFirst(a, b) || a.provider.localeCompare(b.provider, "en"));
};

export type SeparateRow = Row & { separateRun: SeparateRun };
const newestFirst = (a: SeparateRow, b: SeparateRow): number => b.separateRun.date.localeCompare(a.separateRun.date) || b.separateRun.campaign.localeCompare(a.separateRun.campaign);
/** The rows from runs of their own: by provider name, because they have no rank, and each provider's newest run first. */
export const separate = (track: CampaignTrack): SeparateRow[] =>
  track.rows.filter((r): r is SeparateRow => r.separateRun !== null).sort((a, b) => a.provider.localeCompare(b.provider, "en") || newestFirst(a, b));
/** The same rows, one entry a provider: its newest run, and the ones before it. */
export const separateByProvider = (track: CampaignTrack): { newest: SeparateRow; earlier: SeparateRow[] }[] =>
  [...Map.groupBy(separate(track), (r) => r.provider).values()].flatMap(([newest, ...earlier]) => (newest ? [{ newest, earlier }] : []));

/**
 * Puts an add-on's rows into its campaign and drops those providers from "not run". A row that says it is from a
 * separate run stays marked as one, and leaves the provider's ranked row and its other separate runs alone. Every other
 * row is marked as a later run and takes the place of the provider's earlier row. When the provider already had a
 * ranked row, that row is not lost: it goes under the new one as `earlier`, with its own date, and the newest run ranks.
 */
export function withAddon(campaign: Campaign, addon: Addon): Campaign {
  const laterRun = { campaign: addon.campaign, date: addon.date, note: addon.note };
  const later = addon.tracks.some((t) => t.rows.some((r) => !r.separateRun));
  const unknown = addon.tracks.find((t) => !campaign.tracks.some((c) => c.id === t.id));
  if (unknown) throw new Error(`Add-on ${addon.campaign} has a ${unknown.id} track, and ${campaign.id} does not.`);
  const names = new Map([...campaign.providers, ...addon.providers].map((p) => [p.id, p.name]));
  return {
    ...campaign,
    to: later && addon.date > campaign.to ? addon.date : campaign.to,
    addons: [...new Set([...campaign.addons, addon.campaign, ...addon.tracks.flatMap((t) => t.rows.flatMap((r) => (r.separateRun ? [r.separateRun.campaign] : [])))])],
    providers: [...names].map(([id, name]) => ({ id, name })),
    sources: [...campaign.sources, ...addon.sources],
    tracks: campaign.tracks.map((track) => {
      const { rows = [], notes = [], gaps = [], standing } = addon.tracks.find((t) => t.id === track.id) ?? {};
      if (!rows.length) return track;
      const before = (provider: string): EarlierRun[] =>
        track.rows.flatMap((old) => {
          if (old.provider !== provider || old.separateRun) return [];
          const { earlier = [], ...row } = old;
          return [{ ...row, date: old.laterRun?.date ?? track.date, campaign: old.laterRun?.campaign ?? track.campaign }, ...earlier];
        });
      const added = rows.map((r): Row => {
        if (r.separateRun) return { ...r, laterRun: null };
        const earlier = before(r.provider);
        return { ...r, laterRun, ...(earlier.length ? { earlier } : {}) };
      });
      const replaced = (provider: string, run: string | null): boolean => rows.some((r) => r.provider === provider && (r.separateRun?.campaign ?? null) === run);
      const all = { ...track, rows: [...track.rows.filter((r) => !replaced(r.provider, r.separateRun?.campaign ?? null)), ...added] };
      // The newest rerun's build saw every posted row beside the new one, so its tiers and gaps hold for the whole track.
      const tiered = (r: Row): Row => (standing?.tiers[r.provider] && !r.separateRun ? { ...r, tier: standing.tiers[r.provider] ?? r.tier } : r);
      return {
        ...track,
        // "Every provider returned all 30 pages right" is about the ranked rows only.
        scoreNote: rows.some((r) => r.separateRun) ? track.scoreNote.replace(/^Every provider /, "Every ranked provider ") : track.scoreNote,
        rows: [...all.rows.filter((r) => !r.separateRun).map(tiered), ...separate(all)],
        unranked: track.unranked.filter((x) => !replaced(x.provider, null)),
        notRun: track.notRun.filter((x) => !rows.some((r) => r.provider === x.provider)),
        notes: [...track.notes, ...notes],
        gaps: standing ? standing.gaps : [...track.gaps.filter((g) => !replaced(g.provider, null)), ...gaps],
      };
    }),
  };
}

/**
 * Marks runs under way on a campaign. An entry must name a provider and tracks the campaign has, on a track that takes
 * later runs, and the provider must have no ranked row there. So an entry left behind after its row lands stops the build.
 */
export function withUpcoming(campaign: Campaign, entries: readonly Upcoming[]): Campaign {
  for (const u of entries) {
    if (!campaign.providers.some((p) => p.id === u.provider)) throw new Error(`A run under way in ${campaign.id} names ${u.provider}, which the campaign does not list.`);
    for (const id of u.tracks) {
      const track = campaign.tracks.find((t) => t.id === id);
      if (!track) throw new Error(`A run under way in ${campaign.id} names a ${id} track, and the campaign has none.`);
      if (track.closed) throw new Error(`A run under way in ${campaign.id} names ${id}, and no provider can be added to that track.`);
      if (track.rows.some((r) => r.provider === u.provider && !r.separateRun)) throw new Error(`${u.provider} has a row on ${campaign.id} ${id}. Delete its entry from "upcoming" in src/data/site.json.`);
    }
  }
  return { ...campaign, upcoming: [...(campaign.upcoming ?? []), ...entries] };
}

/** The campaign the home and track pages show first. An id with no campaign file stops the build. */
export function pickFeatured(all: readonly Campaign[], id: string): Campaign {
  const found = all.find((c) => c.id === id);
  if (!found) throw new Error(`src/data/site.json features campaign ${id}, and src/data/campaigns has no ${id}.json.`);
  return found;
}

/** Read from disk beside the campaign files, so the two always come from the same tree. */
const site = siteSchema.parse(JSON.parse(readFileSync(join(process.cwd(), "src/data/site.json"), "utf8")));

function load(): Campaign[] {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
  const parsed = files.map((f): unknown => JSON.parse(readFileSync(join(DIR, f), "utf8")));
  // A quick check is a diagnostic. One dropped here stops the build with its own message, not a schema error.
  parsed.forEach((x, i) => refuseQuickJson(x, `src/data/campaigns/${files[i]}`));
  const isAddon = (x: unknown): boolean => typeof x === "object" && x !== null && "addsTo" in x;
  const addons = parsed.filter(isAddon).map((x) => addonSchema.parse(x)).sort((a, b) => a.date.localeCompare(b.date) || a.campaign.localeCompare(b.campaign));
  const campaigns = parsed.filter((x) => !isAddon(x)).map((x) => campaignSchema.parse(x));
  for (const a of addons) if (!campaigns.some((c) => c.id === a.addsTo)) throw new Error(`Add-on ${a.campaign} names campaign ${a.addsTo}, which has no file.`);
  for (const id of Object.keys(site.upcoming)) if (!campaigns.some((c) => c.id === id)) throw new Error(`src/data/site.json lists runs under way in campaign ${id}, which has no file.`);
  for (const c of campaigns) for (const t of c.tracks) reportNotes.set(`${c.id} ${t.id}`, t.notes);
  return campaigns
    .map((c) => addons.filter((a) => a.addsTo === c.id).reduce(withAddon, c))
    .map((c) => withUpcoming(c, site.upcoming[c.id] ?? []))
    .sort((a, b) => b.from.localeCompare(a.from));
}

/** The notes each campaign file holds for its own tracks, by "campaign track". */
const reportNotes = new Map<string, readonly string[]>();
/** A track's notes from its campaign's own report, without the ones that later and separate runs added. */
export const ownNotes = (campaign: Campaign, track: CampaignTrack): readonly string[] => reportNotes.get(`${campaign.id} ${track.id}`) ?? [];

/** Newest first. */
export const campaigns: readonly Campaign[] = load();
const [first] = campaigns;
if (!first) throw new Error("src/data/campaigns holds no campaign file.");
/** The newest campaign by date. */
export const latest: Campaign = first;
/** The campaign shown first, set by "featured" in src/data/site.json. It need not be the newest. */
export const featured: Campaign = pickFeatured(campaigns, site.featured);
export const featuredReason: string | null = site.featuredReason ?? null;
/** The featured campaign, then the others, newest first. */
export const ordered: readonly Campaign[] = [featured, ...campaigns.filter((c) => c !== featured)];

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

/** Each campaign's run of one track: the featured campaign's first, then the others, newest first. */
export const runsOfTrack = (id: string): { campaign: Campaign; track: CampaignTrack }[] =>
  ordered.flatMap((campaign) => campaign.tracks.filter((t) => t.id === id).map((track) => ({ campaign, track })));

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

/** The note of a provider's run under way on this track, or null when it has none. */
export const underWay = (campaign: Campaign, track: CampaignTrack, provider: string): string | null =>
  campaign.upcoming?.find((u) => u.provider === provider && u.tracks.includes(track.id))?.note ?? null;
/** A provider's runs under way in a campaign. */
export const upcomingFor = (campaign: Campaign, provider: string): Upcoming[] => (campaign.upcoming ?? []).filter((u) => u.provider === provider);

/** Every provider the campaign names that has no row here, with the reason when the run recorded one, and the note of a run under way. */
export function absent(campaign: Campaign, track: CampaignTrack): { provider: string; reason: string | null; stopped: boolean; underWay: string | null }[] {
  const stopped = new Map(track.unranked.map((u) => [u.provider, u.reason]));
  const has = new Set(track.rows.filter((r) => !(r.separateRun && stopped.has(r.provider))).map((r) => r.provider));
  const why = new Map(track.notRun.map((n) => [n.provider, n.reason]));
  return campaign.providers
    .filter((p) => !has.has(p.id))
    .map((p) => ({ provider: p.id, reason: stopped.get(p.id) ?? why.get(p.id) ?? null, stopped: stopped.has(p.id), underWay: underWay(campaign, track, p.id) }))
    .sort((a, b) => providerName(a.provider).localeCompare(providerName(b.provider), "en"));
}

/** The number a track is ranked by, as text. */
export const scoreText = (track: CampaignTrack, row: Row): string => (track.rankBy === "medianMs" ? (row.medianMs === null ? "no time" : seconds(row.medianMs)) : pct(row.rate));

/** How many pages came back right, when the track is ranked by time and this row missed some. Null when the score already says it. */
export const shortfall = (track: CampaignTrack, row: Row): string | null => (track.rankBy === "medianMs" && row.rate < 1 ? `${row.successes ?? Math.round(row.rate * row.tasks)} of ${row.tasks} right` : null);

/** True when a campaign has a row for this provider anywhere, ranked or from a separate run. */
export const ranIn = (campaign: Campaign, provider: string): boolean => campaign.tracks.some((t) => t.rows.some((r) => r.provider === provider));
/** True when a campaign ranks this provider anywhere. */
export const rankedIn = (campaign: Campaign, provider: string): boolean => campaign.tracks.some((t) => t.rows.some((r) => r.provider === provider && !r.separateRun));

/** The day a campaign's file last changed: its last call, or the date of a separate run added since. */
export const updatedOn = (campaign: Campaign): string => campaign.tracks.flatMap((t) => separate(t).map((r) => r.separateRun.date)).reduce((a, b) => (b > a ? b : a), campaign.to);

/**
 * Why nobody can be added to this track, once the campaign has rows from a later or separate run. Before that, no row
 * on the site raises the question.
 */
export const closedNote = (campaign: Campaign, track: CampaignTrack): string | null => (campaign.addons.length ? track.closed : null);

/** A run file's words as a sentence: a capital first, a full stop last. */
export const sentence = (text: string): string => {
  const t = text.trim();
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."}`;
};

export type Separate = { track: CampaignTrack; row: SeparateRow };
/**
 * What sets separate-run rows apart, in plain words: `shared` holds for all the rows given, `own` is what differs from
 * one track to the next. The words about pages, checker, client and what changed are the run files' own. Where a
 * provider has several runs on a track, the newest is described and the ones before it are named by date.
 */
export function separateText(rows: readonly Separate[]): { shared: string; own: { track: CampaignTrack; text: string }[] } {
  const distinct = (values: readonly string[]): string[] => [...new Set(values)];
  const daysOf = (list: readonly Separate[]): string => listText(distinct(list.map((x) => x.row.separateRun.date)).sort().map(day));
  const newest = rows.filter((x) => !rows.some((y) => y.track.id === x.track.id && y.row.provider === x.row.provider && newestFirst(y.row, x.row) < 0));
  const earlier = rows.filter((x) => !newest.includes(x));
  const first = newest[0]?.row.separateRun;
  if (!first) return { shared: "", own: [] };
  const parts = (["pages", "checker", "client"] as const).map((key) => ({ key, same: distinct(newest.map((x) => x.row.separateRun[key])).length === 1 }));
  return {
    shared: [
      `Web Data Bench ran ${listText(distinct(newest.map((x) => providerName(x.row.provider))))} separately on ${daysOf(newest)}. That is not the same measurement as the ranked rows, so it has no rank.`,
      ...parts.filter((p) => p.same).map((p) => sentence(first[p.key])),
      ...(newest.some((x) => x.track.rankBy === "medianMs") ? ["The calls came from a different machine and place, so small differences in time mean nothing."] : []),
      ...(earlier.length ? [`Earlier runs, from ${daysOf(earlier)}, are listed on the track page.`, ...distinct(newest.flatMap((x) => (x.row.separateRun.changed ? [sentence(x.row.separateRun.changed)] : [])))] : []),
    ].join(" "),
    own: parts.every((p) => p.same) ? [] : newest.map(({ track, row }) => ({ track, text: parts.filter((p) => !p.same).map((p) => sentence(row.separateRun[p.key])).join(" ") })),
  };
}

export type Run = { row: Row; date: string; run: string; shown: boolean };
/**
 * Every run of each provider measured after the rest of the track, newest first, with the one the chart shows marked.
 * A provider measured only with the rest of the track is not in it.
 */
export const history = (track: CampaignTrack): Run[] => [
  ...ranked(track).flatMap((r): Run[] => (r.laterRun ? [{ row: r, date: r.laterRun.date, run: r.laterRun.campaign, shown: true }, ...(r.earlier ?? []).map((e) => ({ row: { ...e, laterRun: null }, date: e.date, run: e.campaign, shown: false }))] : [])),
  ...separateByProvider(track).flatMap(({ newest, earlier }) => [newest, ...earlier].map((r): Run => ({ row: r, date: r.separateRun.date, run: r.separateRun.campaign, shown: r === newest }))),
];
export const hasHistory = (track: CampaignTrack): boolean => history(track).length > 0;

const rightOf = (r: Row): string => `${r.successes ?? Math.round(r.rate * r.tasks)} of ${r.tasks}`;

/**
 * One track's notes on its separate-run rows. First a note for each newest run, with how many pages each provider got
 * right. Then one for each run before it: its date and score, what it did differently, and what changed after it.
 */
export function separateNotes(track: CampaignTrack): { earlier: boolean; text: string }[] {
  const providers = separateByProvider(track);
  const current = [...Map.groupBy(providers.map((p) => p.newest), (r) => JSON.stringify(r.separateRun)).values()].map((rows) => ({
    earlier: false,
    text: [separateText(rows.map((row) => ({ track, row }))).shared, ...rows.map((r) => `${providerName(r.provider)} returned ${rightOf(r)} pages right.`)].join(" "),
  }));
  const before = providers.flatMap(({ newest, earlier }) =>
    earlier.map((row, i) => {
      const next = earlier[i - 1] ?? newest;
      const timed = track.rankBy === "medianMs" && row.medianMs !== null ? `, with a median call of ${seconds(row.medianMs)}` : "";
      const differed = (["pages", "checker", "client"] as const).filter((k) => row.separateRun[k] !== next.separateRun[k]).map((k) => sentence(row.separateRun[k]));
      return { earlier: true, text: [`${providerName(row.provider)}'s earlier run, on ${day(row.separateRun.date)}, returned ${rightOf(row)} pages right${timed}.`, ...differed, ...(next.separateRun.changed ? [sentence(next.separateRun.changed)] : [])].join(" ") };
    }),
  );
  return [...current, ...before];
}
