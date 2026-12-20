import { Fragment } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/ds/json-ld";
import { Section } from "@/components/ds/shell";
import { campaigns, closedNote, history, latest, ordered, providerBySlug, providers, rankedIn, ranIn, scoreText, separate, separateByProvider, separateText, shortfall, standing, trackName, trackNameInline, underWay, upcomingFor, type Provider, type SeparateRow, type Standing } from "@/lib/campaigns";
import { ciText, cents, daySpan, dollars, listText, seconds } from "@/lib/format";
import { providerFiles, providerSite, siteHost } from "@/lib/providers";
import { absoluteUrl, pageMetadata, repoFile } from "@/lib/site";
import type { Campaign, CampaignTrack } from "@/lib/campaign-schema";

/** One neutral profile each: what the provider ran, what it scored, and the code that called it. */

export const dynamicParams = false;
export const generateStaticParams = () => providers.map((p) => ({ slug: p.slug }));

type Props = { params: Promise<{ slug: string }> };

const scoredIn = (p: Provider): Campaign[] => campaigns.filter((c) => ranIn(c, p.id));

export async function generateMetadata({ params }: Props) {
  const p = providerBySlug((await params).slug);
  if (!p) return {};
  const runs = scoredIn(p);
  return pageMetadata({
    path: `/providers/${p.slug}`,
    title: `${p.name} in Web Data Bench`,
    description: runs.length ? `${p.name}'s score, 95% interval, cost and time on every track of ${runs.map((c) => `campaign ${c.name}`).join(", ")}, with the adapter that called it.` : `${p.name} has an adapter in Web Data Bench and has not run in a campaign yet.`,
  });
}

/** Where a provider stands on a track, with the newest of its separate runs when it has any. */
type Line = { track: CampaignTrack; at: Standing | { kind: "separate"; row: SeparateRow } };
function linesOf(campaign: Campaign, provider: Provider): Line[] {
  return campaign.tracks.flatMap((track): Line[] => {
    const at = standing(track, provider.id);
    const apart = separateByProvider(track).filter((x) => x.newest.provider === provider.id).map(({ newest: row }): Line => ({ track, at: { kind: "separate", row } }));
    return apart.length && at.kind === "not-run" ? apart : [{ track, at }, ...apart];
  });
}

function CampaignRows({ campaign, provider }: { campaign: Campaign; provider: Provider }) {
  const rows = linesOf(campaign, provider);
  const apart = separateText(campaign.tracks.flatMap((track) => separate(track).filter((r) => r.provider === provider.id).map((row) => ({ track, row }))));
  const again = campaign.tracks.filter((t) => history(t).some((r) => r.row.provider === provider.id));
  return (
    <>
      <div className="scroller" tabIndex={0} role="region" aria-label={`${provider.name} in campaign ${campaign.name}`}>
        <table className="plain">
          <caption>
            {provider.name} in campaign {campaign.name}, {daySpan(campaign.from, campaign.to)}.
          </caption>
          <thead>
            <tr>
              <th scope="col">Track</th>
              <th scope="col" className="num">Score</th>
              <th scope="col" className="num">95% interval</th>
              <th scope="col" className="num">Place</th>
              <th scope="col" className="num">Median time</th>
              <th scope="col" className="num">Cost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ track, at }) => (
              <tr key={`${track.id} ${at.kind}`} id={`${campaign.id}-${track.id}${at.kind === "separate" ? "-separate" : ""}`}>
                <th scope="row">
                  <Link href={`/${campaign.id}#${track.id}`}>{trackName(track.id)}</Link>
                </th>
                {at.kind === "ranked" || at.kind === "separate" ? (
                  <>
                    <td className="num">
                      {scoreText(track, at.row)}
                      {shortfall(track, at.row) ? <span className="unit">{shortfall(track, at.row)}</span> : null}
                    </td>
                    <td className="num">{ciText(at.row.ci) ?? <span className="quiet">not given</span>}</td>
                    <td className="num">
                      {at.kind === "separate" ? (
                        <span className="quiet">run separately</span>
                      ) : (
                        <>
                          {at.place} of {at.of}
                          {at.tied ? ", tied" : ""}
                        </>
                      )}
                    </td>
                    <td className="num">{at.row.medianMs === null ? <span className="quiet">not timed</span> : seconds(at.row.medianMs)}</td>
                    <td className="num">
                      {at.row.costUsd === null ? <span className="quiet">no figure</span> : track.cost.label === "per 1,000 pages" ? dollars(at.row.costUsd) : cents(at.row.costUsd)}
                      {at.row.costUsd === null ? null : <span className="unit">{track.cost.label}</span>}
                    </td>
                  </>
                ) : (
                  <td colSpan={5} className="quiet">
                    {at.kind === "unranked" ? `Not ranked: ${at.reason}.` : underWay(campaign, track, provider.id) !== null ? `Run under way, on the same tasks. ${underWay(campaign, track, provider.id)}` : `Not run in this campaign${at.reason ? `: ${at.reason}` : ""}.${closedNote(campaign, track) ? ` ${closedNote(campaign, track)}` : ""}`}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {again.length ? (
        <p className="section-note">
          These are {provider.name}&apos;s newest runs. When each one ran, what differed and any runs before it:{" "}
          {again.map((t, i) => (
            <Fragment key={t.id}>
              {i ? ", " : ""}
              <Link href={`/${t.id}#runs-${campaign.id}`}>{trackNameInline(t.id)}</Link>
            </Fragment>
          ))}
          .
        </p>
      ) : null}
      {apart.shared ? <p className="section-note">{apart.shared}</p> : null}
      {apart.own.length ? (
        <ul className="breakdown">
          {apart.own.map(({ track, text }) => (
            <li key={track.id}>
              {trackName(track.id)}: {text}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

export default async function ProviderPage({ params }: Props) {
  const p = providerBySlug((await params).slug);
  if (!p) notFound();
  const runs = scoredIn(p);
  const files = providerFiles(p.id);
  const site = providerSite(p.id);
  const absentFromLatest = !ranIn(latest, p.id);
  const unranked = campaigns.filter((c) => ranIn(c, p.id) && !rankedIn(c, p.id));
  const apart = campaigns.some((c) => c.tracks.some((t) => separate(t).some((r) => r.provider === p.id)));
  const scored = campaigns.filter((c) => rankedIn(c, p.id));
  const at = providers.findIndex((x) => x.id === p.id);
  const next = providers[(at + 1) % providers.length] ?? p;
  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "WebPage",
          name: `${p.name} in Web Data Bench`,
          url: absoluteUrl(`/providers/${p.slug}`),
          about: site ? { "@type": "Organization", name: p.name, url: site, sameAs: [site] } : { "@type": "Thing", name: p.name },
          isBasedOn: runs.map((c) => absoluteUrl(`/data/${c.id}.json`)),
        }}
      />
      <div className="page-head">
        <h1>{p.name}</h1>
        <p className="lede">
          {absentFromLatest ? `Not run in campaign ${latest.name}, the newest. ` : ""}
          {unranked.length ? `Run separately beside campaign ${listText(unranked.map((c) => c.name).reverse())} and not ranked there. ` : ""}
          {scored.length ? `Scored in ${scored.map((c) => c.name).reverse().join(", ")}.` : unranked.length ? "" : "It has not run in a campaign yet."} The tasks, the agent and the grader are the same for every {apart ? "ranked row" : "provider"}.
        </p>
        {site ? (
          <p className="provider-site">
            Website <a href={site}>{siteHost(site)}</a>
          </p>
        ) : null}
      </div>
      {ordered
        .filter((c) => ranIn(c, p.id) || c.providers.some((x) => x.id === p.id))
        .map((c) => (
          <Section key={c.id} id={c.id} title={`Campaign ${c.name}`}>
            {ranIn(c, p.id) ? (
              <CampaignRows campaign={c} provider={p} />
            ) : (
              <p className="section-note">
                Not run in this campaign. The run recorded the reason as: {c.tracks.flatMap((t) => t.notRun.filter((n) => n.provider === p.id).map((n) => n.reason))[0] ?? "none given"}.
                {upcomingFor(c, p.id).map((u) => ` A run on ${listText(u.tracks.map(trackNameInline))} is under way, on the same tasks. ${u.note}`)}
              </p>
            )}
          </Section>
        ))}
      <Section id="code" title="How it is called">
        <div className="prose">
          <p>
            The adapter calls the provider&apos;s public API with a plain fetch, no SDK and no retries of its own.
            {files.adapter ? (
              <>
                {" "}
                Read <a href={repoFile(files.adapter)}>{files.adapter}</a>
              </>
            ) : null}
            {files.settings ? (
              <>
                {" "}
                and <a href={repoFile(files.settings)}>the settings it sends</a>
              </>
            ) : null}
            . {p.name} or anyone else can change both with a pull request, and the change runs in the next campaign.
          </p>
        </div>
      </Section>
      <p className="next">
        Next provider: <Link href={`/providers/${next.slug}`}>{next.name}</Link>
      </p>
    </>
  );
}
