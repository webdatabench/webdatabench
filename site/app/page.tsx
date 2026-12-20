import Link from "next/link";
import { costText, ovalClass, scaleOf } from "@/components/ds/chart";
import { JsonLd } from "@/components/ds/json-ld";
import { type Frame, type MarkRow, Marking } from "@/components/ds/marking";
import { HomeFooter } from "@/components/ds/shell";
import type { CampaignTrack, Row } from "@/lib/campaign-schema";
import { featured, latest, providerName, ranked, scoreText, separateByProvider, shortfall, trackName, trackNameInline } from "@/lib/campaigns";
import { daySpan, listText } from "@/lib/format";
import { datasetLd, pageMetadata, SITE_NAME, SITE_URL } from "@/lib/site";
import { trackInfo } from "@/lib/tracks";

/**
 * The home page is one screen. It holds the h1, one sentence, a way to the results and the method, and one living
 * chart: the featured campaign's agent tracks, ranked the way the results page ranks them, one track at a time.
 * Everything else the home page used to hold is on /results.
 */

const agentTracks = featured.tracks.filter((t) => trackInfo(t.id).kind === "agent");
const span = daySpan(featured.from, featured.to);
const newest = latest.id === featured.id ? null : latest;

export const metadata = pageMetadata({
  path: "/",
  title: `${SITE_NAME}: web data APIs graded by finished tasks`,
  description: `An open benchmark of web data APIs for AI agents. Same agent, same frozen tasks, a script checks every answer. Campaign ${featured.name}, ${span}: ${listText(agentTracks.map((t) => trackNameInline(t.id)))}, with 95% intervals where the run gives them, cost and raw JSON.${newest ? ` Campaign ${newest.name} is the newest.` : ""}`,
});

/** One row of the chart, with every position worked out here so the client gets plain strings. */
function markRow(track: CampaignTrack, row: Row, at: (v: number) => string): MarkRow {
  const timed = track.rankBy === "medianMs";
  const value = timed ? (row.medianMs ?? 0) : row.rate;
  const range: readonly [number, number] | null = timed ? (row.p95Ms === null ? null : [value, row.p95Ms]) : row.ci;
  return {
    provider: row.provider,
    name: providerName(row.provider),
    at: at(value),
    range: range && range[1] > range[0] ? [at(range[0]), at(range[1])] : null,
    capLow: !timed,
    score: scoreText(track, row),
    cost: costText(track, row),
    missed: shortfall(track, row),
    mark: ovalClass(track, row),
    apart: Boolean(row.separateRun),
  };
}

function frameOf(track: CampaignTrack): Frame {
  const scale = scaleOf(track);
  const rows = ranked(track);
  const apart = separateByProvider(track).map((p) => p.newest);
  const timed = track.rankBy === "medianMs";
  const unit = track.cost.label === "per 1,000 pages" ? "pages" : "tasks";
  const tiers = rows.some((r) => r.tier !== null);
  const key = [
    ...(tiers ? [{ kind: "", text: "Filled, the gap to the best could be chance.", short: "Could be chance" }, { kind: "oval-open", text: "Open, the gap rules out chance.", short: "Rules out chance" }] : []),
    ...(tiers && rows.some((r) => r.tier === null) ? [{ kind: "oval-untested", text: "Dashed, the gap was not tested.", short: "Not tested" }] : []),
    ...(apart.length ? [{ kind: "oval-apart", text: "Run separately, so not ranked.", short: "Run separately" }] : []),
  ];
  return {
    id: track.id,
    name: trackName(track.id),
    does: trackInfo(track.id).does,
    size: `${track.tasks} ${unit}`,
    cost: track.cost.label,
    caption: `${trackName(track.id)}, campaign ${featured.name}. ${track.scoreLabel}, and cost ${track.cost.label}. ${track.tasks} ${unit}.`,
    scaleLabel: timed ? "Median call, with a line to the 95th percentile" : "Score on a scale from 0 to 100%",
    scoreHead: timed ? "Median" : "Score",
    ticks: scale.ticks,
    rows: rows.map((r) => markRow(track, r, scale.at)),
    apart: apart.map((r) => markRow(track, r, scale.at)),
    key,
  };
}

const frames = agentTracks.map(frameOf);
/** Every frame gets the row height of the longest, so the chart keeps one size as it steps. */
const rows = Math.max(...frames.map((f) => f.rows.length + (f.apart.length ? f.apart.length + 1 : 0)));

export default function Home() {
  return (
    <>
      <JsonLd data={{ "@context": "https://schema.org", "@type": "WebSite", name: SITE_NAME, url: SITE_URL }} />
      <JsonLd data={datasetLd(featured, featured.tracks, "/")} />
      <main id="main" className="home">
        <div className="home-head">
          <h1>Web data APIs, graded on finished tasks</h1>
          <div className="home-act">
            <p>Each provider is the only tool of the same agent, and a script checks every answer against an official key.</p>
            <p className="home-links">
              <Link href="/results" className="button">
                See every result
              </Link>
              <Link href="/methodology">How it is graded</Link>
            </p>
          </div>
        </div>
        {frames.length ? <Marking frames={frames} rows={rows} label={`Campaign ${featured.name}, one agent track at a time`} /> : null}
      </main>
      <HomeFooter />
    </>
  );
}
