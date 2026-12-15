import Link from "next/link";
import { RankedChart, SeparateLabel, SeparateScore } from "@/components/ds/chart";
import { JsonLd } from "@/components/ds/json-ld";
import { Section } from "@/components/ds/shell";
import { AnswerSheet } from "@/components/ds/sheet";
import type { CampaignTrack } from "@/lib/campaign-schema";
import { absent, latest, providerName, ranked, scoreText, separate, separateByProvider, separateText, trackName, trackNameInline } from "@/lib/campaigns";
import { daySpan, listText, shortDay } from "@/lib/format";
import { dataPath, datasetLd, pageMetadata, REPO, SITE_NAME, SITE_URL } from "@/lib/site";
import { trackInfo } from "@/lib/tracks";

const agentTracks = latest.tracks.filter((t) => trackInfo(t.id).kind === "agent");
const apiTracks = latest.tracks.filter((t) => trackInfo(t.id).kind === "api");
const span = daySpan(latest.from, latest.to);

export const metadata = pageMetadata({
  path: "/",
  title: `${SITE_NAME}: web data APIs graded by finished tasks`,
  description: `An open benchmark of web data APIs for AI agents. Same agent, same frozen tasks, a script checks every answer. Campaign ${latest.name}, ${span}: ${listText(agentTracks.map((t) => trackNameInline(t.id)))}, with 95% intervals where the run gives them, cost and raw JSON.`,
});

/** The API tracks side by side: a row for each provider, a column for each track. */
function ApiTracks({ tracks }: { tracks: readonly CampaignTrack[] }) {
  const names = (rows: readonly { provider: string }[]) => [...new Set(rows.map((r) => r.provider))].sort((a, b) => providerName(a).localeCompare(providerName(b), "en"));
  const ids = names(tracks.flatMap(ranked));
  const apart = names(tracks.flatMap(separate));
  return (
    <div className="scroller" tabIndex={0} role="region" aria-label="API tracks by provider">
      <table className="plain">
        <caption>
          Campaign {latest.name}, {shortDay(tracks[0]?.date ?? latest.from)} to {shortDay(tracks.at(-1)?.date ?? latest.to)}. Providers in alphabetical order.
        </caption>
        <thead>
          <tr>
            <th scope="col">Provider</th>
            {tracks.map((t) => (
              <th scope="col" key={t.id} className="num">
                <Link href={`/${t.id}`}>{trackName(t.id)}</Link>
                <span className="unit">{t.rankBy === "medianMs" ? "median call" : "pages right"}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ids.map((id) => (
            <tr key={id}>
              <th scope="row">{providerName(id)}</th>
              {tracks.map((t) => {
                const row = ranked(t).find((r) => r.provider === id);
                return (
                  <td key={t.id} className="num">
                    {row ? scoreText(t, row) : <span className="quiet">{separate(t).some((r) => r.provider === id) ? "see below" : "not run"}</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        {apart.length ? (
          <tbody>
            <SeparateLabel columns={tracks.length + 1} />
            {apart.map((id) => {
              const runs = tracks.map((track) => ({ track, all: separateByProvider(track).find((p) => p.newest.provider === id) }));
              const before = Math.max(...runs.map((r) => r.all?.earlier.length ?? 0));
              return [
                <tr key={id}>
                  <th scope="row">{providerName(id)}</th>
                  {runs.map(({ track, all }) => (
                    <td key={track.id} className="num">
                      {all ? <SeparateScore track={track} row={all.newest} /> : <span className="quiet">{ranked(track).some((r) => r.provider === id) ? "see above" : "not run"}</span>}
                    </td>
                  ))}
                </tr>,
                ...Array.from({ length: before }, (_, i) => (
                  <tr key={`${id} ${i}`} className="earlier-run">
                    <th scope="row">
                      <span className="sr-only">{providerName(id)}, earlier run, </span>
                      {listText([...new Set(runs.flatMap((r) => (r.all?.earlier[i] ? [r.all.earlier[i].separateRun.date] : [])))].sort().map(shortDay))}
                    </th>
                    {runs.map(({ track, all }) => {
                      const row = all?.earlier[i];
                      return (
                        <td key={track.id} className="num">
                          {row ? <SeparateScore track={track} row={row} /> : null}
                        </td>
                      );
                    })}
                  </tr>
                )),
              ];
            })}
          </tbody>
        ) : null}
      </table>
    </div>
  );
}

export default function Home() {
  const [lead, ...rest] = agentTracks;
  const apart = separateText(apiTracks.flatMap((track) => separate(track).map((row) => ({ track, row }))));
  const everywhereAbsent = latest.providers.filter((p) => latest.tracks.every((t) => absent(latest, t).some((a) => a.provider === p.id && !a.stopped))).sort((a, b) => a.name.localeCompare(b.name, "en"));
  return (
    <>
      <JsonLd data={{ "@context": "https://schema.org", "@type": "WebSite", name: SITE_NAME, url: SITE_URL }} />
      <JsonLd data={datasetLd(latest, latest.tracks, "/")} />
      <div className="intro">
        <h1>Web data APIs, graded on whether the agent finished the task</h1>
        <p className="lede">
          Every provider is the only tool of the same agent, on the same frozen tasks. A script checks each answer against a key from an official source.
        </p>
        <AnswerSheet />
      </div>

      {lead ? (
        <section id={lead.id} aria-labelledby={`${lead.id}-title`} className="section lead-track">
          <h2 id={`${lead.id}-title`}>{trackName(lead.id)}</h2>
          <p className="section-note">
            {trackInfo(lead.id).does} {latest.ranBy.name === SITE_NAME ? "" : `${latest.ranBy.name} ran campaign ${latest.name}. `}
            <Link href={`/${lead.id}`}>Times, settings and earlier runs</Link>
          </p>
          <RankedChart campaign={latest} track={lead} anchor={`${lead.id}-ranked`} />
        </section>
      ) : null}

      <section className="section track-pairs" aria-label="More agent tracks">
        {rest.map((t) => (
          <div key={t.id} id={t.id} className="track-pair">
            <h2>{trackName(t.id)}</h2>
            <p className="section-note">
              {trackInfo(t.id).does} <Link href={`/${t.id}`}>More on {trackNameInline(t.id)}</Link>
            </p>
            <RankedChart campaign={latest} track={t} anchor={`${t.id}-ranked`} />
          </div>
        ))}
      </section>

      {apiTracks.length ? (
        <Section id="api-tracks" title="The API by itself">
          <p className="section-note">These tracks leave the agent out. Each provider is called once for every hosted test page, and the right answer is known.</p>
          <ApiTracks tracks={apiTracks} />
          {apart.shared ? (
            <p className="section-note">
              {apart.shared}
              {apart.own.length ? " Each track's page says what else its run changed." : null}
            </p>
          ) : null}
        </Section>
      ) : null}

      <Section id="reading" title="Before you quote a number">
        <div className="prose">
          <p>
            Many gaps between providers are too small to call. Where a report tests them, a gap counts only when its 95% interval leaves out zero. Each track stands alone, and there is no overall rank.
          </p>
          {everywhereAbsent.length ? (
            <p>
              {listText(everywhereAbsent.map((p) => p.name))} {everywhereAbsent.length === 1 ? "was" : "were"} not run in this campaign. That says nothing about how they would score.
            </p>
          ) : null}
          <p>
            <Link href="/methodology">How a campaign is frozen, run and graded</Link>
          </p>
        </div>
      </Section>

      <Section id="agents" title="Read it from an agent">
        <div className="prose">
          <p>
            Every number here is in one JSON file per campaign, and the pages are built from those files. <a href="/llms.txt">llms.txt</a> lists them with each track and field. The code, tasks and rows are in <a href={REPO}>the repository</a>.
          </p>
        </div>
        <pre className="command" tabIndex={0}>
          <code>curl {SITE_URL}{dataPath(latest.id)}</code>
        </pre>
      </Section>
    </>
  );
}
