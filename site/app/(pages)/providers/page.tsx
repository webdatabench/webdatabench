import Link from "next/link";
import { ScoreCell } from "@/components/ds/chart";
import { featured, providers, rankedIn, trackName, campaigns } from "@/lib/campaigns";
import { daySpan } from "@/lib/format";
import { providerSite, siteHost } from "@/lib/providers";
import { pageMetadata, REPO } from "@/lib/site";
import { trackInfo } from "@/lib/tracks";

export const metadata = pageMetadata({
  path: "/providers",
  title: "Every web data API in the benchmark",
  description: `${providers.length} web data APIs, with each one's score on every agent track of campaign ${featured.name} or the fact that it was not run.`,
});

function Site({ id }: { id: string }) {
  const site = providerSite(id);
  return site ? <a href={site}>{siteHost(site)}</a> : <span className="quiet">not listed</span>;
}

const tracks = featured.tracks.filter((t) => trackInfo(t.id).kind === "agent");

export default function Providers() {
  return (
    <>
      <div className="page-head">
        <h1>Providers</h1>
        <p className="lede">In alphabetical order. Each score is the share of tasks the agent finished with that provider as its only tool.</p>
      </div>
      <div className="scroller" tabIndex={0} role="region" aria-label="Providers">
        <table className="plain">
          <caption>
            Campaign {featured.name}, {daySpan(featured.from, featured.to)}. Each score is the provider's newest run.
          </caption>
          <thead>
            <tr>
              <th scope="col">Provider</th>
              {tracks.map((t) => (
                <th scope="col" key={t.id} className="num">
                  <Link href={`/${t.id}`}>{trackName(t.id)}</Link>
                </th>
              ))}
              <th scope="col" className="num">
                Campaigns
              </th>
              <th scope="col">Website</th>
            </tr>
          </thead>
          <tbody>
            {providers.map((p) => (
              <tr key={p.id} id={p.slug}>
                <th scope="row">
                  <Link href={`/providers/${p.slug}`}>{p.name}</Link>
                </th>
                {tracks.map((t) => (
                  <ScoreCell key={t.id} campaign={featured} track={t} provider={p.id} />
                ))}
                <td className="num">
                  {campaigns
                    .filter((c) => rankedIn(c, p.id))
                    .map((c) => c.name)
                    .reverse()
                    .join(", ") || <span className="quiet">none yet</span>}
                </td>
                <td><Site id={p.id} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="section-note">
        Is yours missing? <a href={`${REPO}/blob/main/CONTRIBUTING.md#add-a-provider`}>Open a pull request with an adapter</a> and it runs in the next campaign.
      </p>
    </>
  );
}
