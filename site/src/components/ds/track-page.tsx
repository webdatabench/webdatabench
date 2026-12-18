import Link from "next/link";
import { DetailTable, RankedChart, RunHistory } from "@/components/ds/chart";
import { JsonLd } from "@/components/ds/json-ld";
import { Section } from "@/components/ds/shell";
import { Boxes } from "@/components/ds/sheet";
import { featured, featuredReason, latest, providerName, runsOfTrack, trackIds, trackName } from "@/lib/campaigns";
import { day, pct } from "@/lib/format";
import { dataPath, datasetLd, repoFile } from "@/lib/site";
import { trackInfo, type TrackInfo } from "@/lib/tracks";

/** The sample task in full: what the agent was told, what it was given, and the key. */
function SampleTask({ sample }: { sample: NonNullable<TrackInfo["sample"]> }) {
  return (
    <Section id="task" title="One task, as the agent got it">
      <div className="task" id={sample.taskId}>
        <p className="task-id">{sample.taskId}</p>
        <blockquote className="task-instruction">{sample.instruction}</blockquote>
        <dl className="task-facts">
          <dt>Given</dt>
          <dd>{sample.input}</dd>
          <dt>Key</dt>
          <dd>
            {sample.key.some((k) => k.value.includes("\n")) ? (
              <details>
                <summary>{sample.keyText}</summary>
                {sample.key.map((k) => (
                  <ol key={k.name} className="key-list">
                    {k.value.split("\n").map((v) => (
                      <li key={v}>{v}</li>
                    ))}
                  </ol>
                ))}
              </details>
            ) : (
              <Boxes text={sample.keyText} />
            )}
          </dd>
          <dt>Key from</dt>
          <dd>{sample.keySource}. Read when the set was frozen.</dd>
          <dt>Task set</dt>
          <dd>
            <a href={repoFile(sample.file)}>The {sample.set}, in the repository</a>
          </dd>
        </dl>
      </div>
    </Section>
  );
}

export function TrackPage({ id }: { id: string }) {
  const info = trackInfo(id);
  const [current, ...others] = runsOfTrack(id);
  const at = trackIds.indexOf(id);
  const next = trackIds[(at + 1) % trackIds.length] ?? trackIds[0] ?? "";
  if (!current) return null;
  const { campaign, track } = current;
  return (
    <>
      <JsonLd data={datasetLd(campaign, [track], `/${id}`)} />
      <div className="page-head">
        <h1>{info.name}</h1>
        <p className="lede">
          {info.does} {info.grading}
        </p>
      </div>

      <section id="results" aria-labelledby="results-title" className="section">
        <h2 id="results-title">
          Campaign {campaign.name}, {day(track.date)}
        </h2>
        <p className="section-note">{track.scoreNote}</p>
        {campaign === featured && featured !== latest && featuredReason && others.some((o) => o.campaign === latest) ? (
          <p className="section-note">
            {featuredReason} <a href={`#${latest.id}`}>Campaign {latest.name} is the newest</a>.
          </p>
        ) : null}
        <RankedChart campaign={campaign} track={track} anchor="ranked" />
        {track.gaps.length ? (
          <div className="prose">
            <p>Gaps that rule out chance:</p>
            <ul>
              {track.gaps.map((g) => (
                <li key={g.provider}>
                  {providerName(g.provider)} finished {Math.abs(Math.round(g.difference * 100))} points fewer than {providerName(g.reference)}. The interval on that gap runs from {Math.abs(Math.round(g.ci[1] * 100))} to {Math.abs(Math.round(g.ci[0] * 100))} points.
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <DetailTable campaign={campaign} track={track} />
        {track.controls.length ? (
          <p className="section-note">
            Controls on the same tasks: {track.controls.map((c) => `${c.name.charAt(0).toLowerCase()}${c.name.slice(1)} ${pct(c.rate)}`).join(", ")}.
          </p>
        ) : null}
        <p className="section-note">
          <a href={dataPath(campaign.id)}>Download campaign {campaign.name} as JSON</a>
        </p>
        <RunHistory campaign={campaign} track={track} />
      </section>

      {others.length ? (
        <Section id="other" title="Other campaigns">
          <p className="section-note">Each campaign has its own chart. Scores from two campaigns cannot be compared, because each used its own tasks. A score that moved between two of them is not a change in the provider.</p>
          {others.map((e) => (
            <div key={e.campaign.id} className="earlier">
              <h3 id={e.campaign.id}>
                <Link href={`/${e.campaign.id}`}>Campaign {e.campaign.name}</Link>, {day(e.track.date)}
              </h3>
              <RankedChart campaign={e.campaign} track={e.track} anchor={`ranked-${e.campaign.id}`} />
              <RunHistory campaign={e.campaign} track={e.track} />
            </div>
          ))}
        </Section>
      ) : null}

      {info.sample ? <SampleTask sample={info.sample} /> : null}

      <p className="next">
        Next track: <Link href={`/${next}`}>{trackName(next)}</Link>
      </p>
    </>
  );
}
