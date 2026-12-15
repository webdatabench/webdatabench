import Link from "next/link";
import { latest, providers, ranIn, ranked, scoreText, trackName, campaigns } from "@/lib/campaigns";
import { daySpan } from "@/lib/format";
import { pageMetadata, REPO } from "@/lib/site";
import { trackInfo } from "@/lib/tracks";

export const metadata = pageMetadata({
  path: "/providers",
  title: "Every web data API in the benchmark",
  description: `${providers.length} web data APIs, with each one's score on every agent track of campaign ${latest.name} or the fact that it was not run.`,
});

const tracks = latest.tracks.filter((t) => trackInfo(t.id).kind === "agent");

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
            Campaign {latest.name}, {daySpan(latest.from, latest.to)}. A dagger marks a row measured later than the rest of its track.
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
            </tr>
          </thead>
          <tbody>
            {providers.map((p) => (
              <tr key={p.id} id={p.slug}>
                <th scope="row">
                  <Link href={`/providers/${p.slug}`}>{p.name}</Link>
                </th>
                {tracks.map((t) => {
                  const row = ranked(t).find((r) => r.provider === p.id);
                  const stopped = t.unranked.some((u) => u.provider === p.id);
                  return (
                    <td key={t.id} className="num">
                      {row ? `${scoreText(t, row)}${row.laterRun ? "†" : ""}` : <span className="quiet">{stopped ? "not ranked" : "not run"}</span>}
                    </td>
                  );
                })}
                <td className="num">
                  {campaigns
                    .filter((c) => ranIn(c, p.id))
                    .map((c) => c.name)
                    .reverse()
                    .join(", ") || <span className="quiet">none yet</span>}
                </td>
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
