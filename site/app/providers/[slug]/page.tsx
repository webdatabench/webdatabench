import Link from "next/link";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/ds/json-ld";
import { Section } from "@/components/ds/shell";
import { campaigns, latest, providerBySlug, providers, ranIn, scoreText, standing, trackName, type Provider } from "@/lib/campaigns";
import { ciText, cents, day, daySpan, dollars, seconds } from "@/lib/format";
import { providerFiles } from "@/lib/providers";
import { absoluteUrl, pageMetadata, repoFile } from "@/lib/site";
import type { Campaign } from "@/lib/campaign-schema";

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

function CampaignRows({ campaign, provider }: { campaign: Campaign; provider: Provider }) {
  const rows = campaign.tracks.map((track) => ({ track, at: standing(track, provider.id) }));
  const later = rows.flatMap(({ track, at }) => (at.kind === "ranked" && at.row.laterRun ? [{ track, run: at.row.laterRun }] : []));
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
              <tr key={track.id} id={`${campaign.id}-${track.id}`}>
                <th scope="row">
                  <Link href={`/${campaign.id}#${track.id}`}>{trackName(track.id)}</Link>
                  {at.kind === "ranked" && at.row.laterRun ? "†" : ""}
                </th>
                {at.kind === "ranked" ? (
                  <>
                    <td className="num">{scoreText(track, at.row)}</td>
                    <td className="num">{ciText(at.row.ci) ?? <span className="quiet">not given</span>}</td>
                    <td className="num">
                      {at.place} of {at.of}
                      {at.tied ? ", tied" : ""}
                    </td>
                    <td className="num">{at.row.medianMs === null ? <span className="quiet">not timed</span> : seconds(at.row.medianMs)}</td>
                    <td className="num">
                      {at.row.costUsd === null ? <span className="quiet">no figure</span> : track.cost.label === "per 1,000 pages" ? dollars(at.row.costUsd) : cents(at.row.costUsd)}
                      {at.row.costUsd === null ? null : <span className="unit">{track.cost.label}</span>}
                    </td>
                  </>
                ) : (
                  <td colSpan={5} className="quiet">
                    {at.kind === "unranked" ? `Not ranked: ${at.reason}.` : `Not run in this campaign${at.reason ? `: ${at.reason}` : ""}.`}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {later.map(({ track, run }) => (
        <p key={track.id} className="section-note">
          † {trackName(track.id)}, later run on {day(run.date)}, campaign {run.campaign}. {run.note}
        </p>
      ))}
    </>
  );
}

export default async function ProviderPage({ params }: Props) {
  const p = providerBySlug((await params).slug);
  if (!p) notFound();
  const runs = scoredIn(p);
  const files = providerFiles(p.id);
  const absentFromLatest = !ranIn(latest, p.id);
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
          about: { "@type": "Thing", name: p.name },
          isBasedOn: runs.map((c) => absoluteUrl(`/data/${c.id}.json`)),
        }}
      />
      <div className="page-head">
        <h1>{p.name}</h1>
        <p className="lede">
          {absentFromLatest ? `Not run in campaign ${latest.name}, the latest. ` : ""}
          {runs.length ? `Scored in ${runs.map((c) => c.name).reverse().join(", ")}.` : "It has not run in a campaign yet."} The tasks, the agent and the grader are the same for every provider.
        </p>
      </div>
      {campaigns
        .filter((c) => ranIn(c, p.id) || c.providers.some((x) => x.id === p.id))
        .map((c) => (
          <Section key={c.id} id={c.id} title={`Campaign ${c.name}`}>
            {ranIn(c, p.id) ? (
              <CampaignRows campaign={c} provider={p} />
            ) : (
              <p className="section-note">
                Not run in this campaign. The run recorded the reason as: {c.tracks.flatMap((t) => t.notRun.filter((n) => n.provider === p.id).map((n) => n.reason))[0] ?? "none given"}.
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
