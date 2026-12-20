import type { Metadata } from "next";
import type { Campaign, CampaignTrack } from "@/lib/campaign-schema";
import { ordered, providerName, providers, ranked, runsOfTrack, scoreText, separate, separateText, shortfall, trackIds, trackName, campaigns, updatedOn } from "@/lib/campaigns";
import { pct, shortDay } from "@/lib/format";

/** Where the site lives, what it links to, and the parts of a page that machines read. */

export const SITE_URL = "https://webdatabench.org";
export const SITE_NAME = "Web Data Bench";
export const REPO = "https://github.com/webdatabench/webdatabench";
export const UPSTREAM_REPO = "https://github.com/opencoredev/scraping-bench";
/** A provider run separately ran other pages and another checker, so the sentence then speaks for the ranked rows only. */
const anySeparate = campaigns.some((c) => c.tracks.some((t) => separate(t).length));
export const MAINTAINED_BY = `Every ${anySeparate ? "ranked " : ""}provider runs the same tasks and grader. Send a pull request to add or fix an adapter.`;

export const absoluteUrl = (path: string): string => (path === "/" ? SITE_URL : `${SITE_URL}${path}`);
export const repoFile = (path: string): string => `${REPO}/blob/main/${path}`;
export const dataPath = (id: string): string => `/data/${id}.json`;

/** Every page, for the sitemap and llms.txt, with the day its numbers are from. The featured campaign's page comes first. */
export const pages = (): { path: string; title: string; date: string }[] => {
  const newest = campaigns.map(updatedOn).sort().at(-1) ?? "";
  return [
    { path: "/", title: "Home", date: newest },
    { path: "/results", title: "Results", date: newest },
    ...ordered.map((c) => ({ path: `/${c.id}`, title: `Campaign ${c.name}`, date: updatedOn(c) })),
    ...trackIds.map((id) => ({ path: `/${id}`, title: trackName(id), date: runsOfTrack(id).map((r) => updatedOn(r.campaign)).sort().at(-1) ?? newest })),
    { path: "/providers", title: "Providers", date: newest },
    ...providers.map((p) => ({ path: `/providers/${p.slug}`, title: p.name, date: newest })),
    { path: "/methodology", title: "Methodology", date: newest },
    { path: "/updates", title: "Changelog", date: newest },
    { path: "/faq", title: "Questions", date: newest },
  ];
};

export function pageMetadata({ title, description, path, image = "home" }: { title: string; description: string; path: string; image?: string }): Metadata {
  const images = [{ url: `/og/${image}.png`, width: 1200, height: 630, alt: `${title}. ${SITE_NAME}` }];
  return {
    title: path === "/" ? { absolute: title } : title,
    description,
    alternates: { canonical: path },
    openGraph: { type: "website", siteName: SITE_NAME, locale: "en_US", url: path, title, description, images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

/** One campaign's rows on one track as schema.org Observations, so a reader of the HTML gets the numbers with their context. */
const observations = (campaign: Campaign, track: CampaignTrack) =>
  [...ranked(track), ...separate(track)].map((r) => ({
    "@type": "Observation",
    name: `${providerName(r.provider)} on ${trackName(track.id)}, ${campaign.name}${r.separateRun ? `, run separately on ${r.separateRun.date} and not ranked` : ""}`,
    observationAbout: { "@type": "Thing", name: providerName(r.provider) },
    measuredProperty: track.scoreLabel,
    value: track.rankBy === "medianMs" ? r.medianMs : r.rate,
    unitText: track.rankBy === "medianMs" ? "milliseconds" : "share of tasks",
    observationDate: r.separateRun?.date ?? r.laterRun?.date ?? track.date,
    description: `${scoreText(track, r)}${shortfall(track, r) ? `, ${shortfall(track, r)}` : ""}${r.ci ? `, 95% interval ${pct(r.ci[0])} to ${pct(r.ci[1])}` : ""}${r.separateRun ? `. ${separateText([{ track, row: { ...r, separateRun: r.separateRun } }]).shared}` : ""}`,
  }));

/** The dataset and its rows, side by side in one graph. Google takes only a URL or a Dataset in `hasPart`, so each row points at the dataset instead. */
export function datasetLd(campaign: Campaign, tracks: readonly CampaignTrack[], path: string): Record<string, unknown> {
  const id = `${absoluteUrl(path)}#dataset`;
  const dataset = {
    "@type": "Dataset",
    "@id": id,
    name: tracks.length === 1 && tracks[0] ? `${SITE_NAME} ${campaign.name}, ${trackName(tracks[0].id)}` : `${SITE_NAME} ${campaign.name}`,
    description: campaign.about.join(" "),
    url: absoluteUrl(path),
    license: "https://opensource.org/license/mit",
    isAccessibleForFree: true,
    temporalCoverage: `${campaign.from}/${campaign.to}`,
    dateModified: updatedOn(campaign),
    creator: { "@type": "Organization", name: campaign.ranBy.name, url: campaign.ranBy.url },
    publisher: { "@type": "Organization", name: SITE_NAME, url: SITE_URL },
    distribution: [{ "@type": "DataDownload", encodingFormat: "application/json", contentUrl: absoluteUrl(dataPath(campaign.id)) }],
    variableMeasured: tracks.map((t) => `${trackName(t.id)}: ${t.scoreLabel}`),
  };
  const rows = tracks.flatMap((t) => observations(campaign, t)).map((o) => ({ ...o, subjectOf: { "@id": id } }));
  return { "@context": "https://schema.org", "@graph": [dataset, ...rows] };
}

/** "v3, Nov 25, 2026" */
export const runTag = (campaign: Campaign, track: CampaignTrack): string => `${campaign.name}, ${shortDay(track.date)}`;
