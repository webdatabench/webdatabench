import Link from "next/link";
import { RankedChart, ScoreCell } from "@/components/ds/chart";
import { JsonLd } from "@/components/ds/json-ld";
import { Section } from "@/components/ds/shell";
import type { Campaign, CampaignTrack } from "@/lib/campaign-schema";
import { featured, featuredReason, latest, providerName, providerSlug, separate, trackName, trackNameInline, upcomingFor } from "@/lib/campaigns";
import { daySpan, listText } from "@/lib/format";
import { dataPath, datasetLd, repoFile } from "@/lib/site";
import { trackInfo } from "@/lib/tracks";

const TrackNote = ({ track }: { track: CampaignTrack }) => (
  <p className="section-note">
    {trackInfo(track.id).does} {track.scoreNote} <Link href={`/${track.id}`}>Full {trackNameInline(track.id)} page</Link>
  </p>
);

/** Every score in the campaign: a row for each track, a column for each provider that has one. */
function AtAGlance({ campaign }: { campaign: Campaign }) {
  const ids = [...new Set(campaign.tracks.flatMap((t) => t.rows.map((r) => r.provider)))].sort((a, b) => providerName(a).localeCompare(providerName(b), "en"));
  return (
    <div className="scroller" tabIndex={0} role="region" aria-label={`Every score in campaign ${campaign.name}`}>
      <table className="plain">
        <caption>Every score, providers in alphabetical order. Tracks in seconds show the median call, where lower is better.{campaign.tracks.some((t) => separate(t).length) ? " A score marked run separately comes from a run of its own and has no rank." : null}</caption>
        <thead>
          <tr>
            <th scope="col">Track</th>
            {ids.map((id) => (
              <th scope="col" key={id} className="num">
                <Link href={`/providers/${providerSlug(id)}`}>{providerName(id)}</Link>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {campaign.tracks.map((t) => (
            <tr key={t.id}>
              <th scope="row">
                <a href={`#${t.id}`}>{trackName(t.id)}</a>
              </th>
              {ids.map((id) => (
                <ScoreCell key={id} campaign={campaign} track={t} provider={id} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One campaign: what it was, every track it ran, who was left out and why, and its files. Drawn entirely from its JSON. */
export function CampaignPage({ campaign }: { campaign: Campaign }) {
  const absences = new Map<string, Set<string>>();
  for (const t of campaign.tracks) for (const n of t.notRun) absences.set(n.provider, (absences.get(n.provider) ?? new Set()).add(`${n.reason}`));
  const scored = new Set(campaign.tracks.flatMap((t) => t.rows.map((r) => r.provider)));
  const never = campaign.providers.filter((p) => !scored.has(p.id)).sort((a, b) => a.name.localeCompare(b.name, "en"));
  const agentTracks = campaign.tracks.filter((t) => trackInfo(t.id).kind === "agent");
  const apiTracks = campaign.tracks.filter((t) => trackInfo(t.id).kind === "api");
  return (
    <>
      <JsonLd data={datasetLd(campaign, campaign.tracks, `/${campaign.id}`)} />
      <div className="page-head">
        <h1>Campaign {campaign.name}</h1>
        {campaign.about.map((p, i) => (
          <p key={p} className={i ? undefined : "lede"}>
            {p}
          </p>
        ))}
        {featured !== latest && campaign === featured ? (
          <p>
            {featuredReason} <Link href={`/${latest.id}`}>Campaign {latest.name} is the newest</Link>.
          </p>
        ) : null}
        {featured !== latest && campaign === latest ? (
          <p>
            This is the newest campaign. {featuredReason ?? `Campaign ${featured.name} is shown first.`} <Link href={`/${featured.id}`}>Campaign {featured.name}</Link>
          </p>
        ) : null}
        <dl className="facts">
          <div>
            <dt>Run by</dt>
            <dd>
              <a href={campaign.ranBy.url}>{campaign.ranBy.name}</a>
            </dd>
          </div>
          <div>
            <dt>Dates</dt>
            <dd>{daySpan(campaign.from, campaign.to)}</dd>
          </div>
          <div>
            <dt>Agent</dt>
            <dd>{campaign.model}</dd>
          </div>
          <div>
            <dt>Rows</dt>
            <dd>
              <a href={dataPath(campaign.id)}>{campaign.id}.json</a>
            </dd>
          </div>
        </dl>
      </div>

      <AtAGlance campaign={campaign} />

      {agentTracks.map((t) => (
        <Section key={t.id} id={t.id} title={trackName(t.id)}>
          <TrackNote track={t} />
          <RankedChart campaign={campaign} track={t} anchor={`${t.id}-ranked`} />
        </Section>
      ))}

      {apiTracks.length ? (
        <div className="section track-pairs">
          {apiTracks.map((t) => (
            <section key={t.id} id={t.id} aria-labelledby={`${t.id}-title`} className="track-pair">
              <h2 id={`${t.id}-title`}>{trackName(t.id)}</h2>
              <TrackNote track={t} />
              <RankedChart campaign={campaign} track={t} anchor={`${t.id}-ranked`} />
            </section>
          ))}
        </div>
      ) : null}

      {never.length ? (
        <Section id="not-run" title="Not run in this campaign">
          <p className="section-note">The reasons are the ones the run recorded, word for word. None of them is a score.</p>
          <dl className="not-run">
            {never.map((p) => (
              <div key={p.id}>
                <dt>
                  <Link href={`/providers/${providerSlug(p.id)}`}>{providerName(p.id)}</Link>
                </dt>
                <dd>
                  {[...(absences.get(p.id) ?? ["no reason recorded"])].join("; ")}
                  {upcomingFor(campaign, p.id).map((u) => (
                    <span key={u.tracks.join(" ")} className="under-way">
                      Run under way on {listText(u.tracks.map(trackNameInline))}, on the same tasks. {u.note}
                    </span>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      ) : null}

      <Section id="files" title="Files">
        <div className="prose">
          <p>
            The page is drawn from <a href={dataPath(campaign.id)}>{campaign.id}.json</a>. That file was written from these reports and rows in the repository:
          </p>
          <ul>
            {campaign.sources.map((s) => (
              <li key={s}>
                <a href={repoFile(s)}>{s}</a>
              </li>
            ))}
          </ul>
        </div>
      </Section>
    </>
  );
}
