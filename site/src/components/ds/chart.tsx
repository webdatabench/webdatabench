import Link from "next/link";
import type { Campaign, CampaignTrack, Row } from "@/lib/campaign-schema";
import { absent, closedNote, hasHistory, history, ownNotes, providerName, providerSlug, ranked, scoreText, separate, separateByProvider, separateNotes, shortfall, standing, trackName, underWay } from "@/lib/campaigns";
import { cents, ciText, day, dollars, listText, seconds, shortDay } from "@/lib/format";

/**
 * One track of one campaign, ranked. A table whose second column is drawn: each provider's score as a pencilled oval on
 * a ruled scale, with its 95% interval as a line through it. Every provider is drawn the same way. Rows from a separate
 * run sit below the ranked ones under their own label, marked with a box in place of the oval. The chart holds one row a
 * provider, its newest run, and no dates. When each row was measured, and the runs before it, are in RunHistory on the
 * track page, which the chart links to. A provider whose run is under way has no row. The notes name it on its own line.
 */

const ROW = 40;

/** Scale for tracks ranked by time: whole steps that hold the slowest 95th percentile. */
function timeScale(track: CampaignTrack): { max: number; step: number } {
  const top = Math.max(...track.rows.flatMap((r) => [r.p95Ms ?? 0, r.medianMs ?? 0]));
  const step = [250, 500, 1000, 2000, 5000, 10_000, 20_000, 60_000].find((s) => top / s <= 5) ?? 120_000;
  return { max: Math.ceil(top / step) * step, step };
}

export type Scale = { at: (v: number) => string; ticks: { x: string; label: string; minor: boolean }[] };
export function scaleOf(track: CampaignTrack): Scale {
  // 3% of air on each side keeps the ovals at 0 and 100 whole.
  const place = (share: number): string => `${(3 + share * 94).toFixed(3)}%`;
  if (track.rankBy === "medianMs") {
    const { max, step } = timeScale(track);
    return { at: (v) => place(v / max), ticks: Array.from({ length: max / step + 1 }, (_, i) => ({ x: place((i * step) / max), label: `${(i * step) / 1000}${i * step === max ? " s" : ""}`, minor: i % 2 === 1 && i * step !== max })) };
  }
  return { at: (v) => place(v), ticks: [0, 0.25, 0.5, 0.75, 1].map((v) => ({ x: place(v), label: v === 1 ? "100%" : String(v * 100), minor: v === 0.25 || v === 0.75 })) };
}

/** Filled, open, or dashed when the chart has tiers and this row's gap was never tested. */
export const ovalClass = (track: CampaignTrack, row: Row): string =>
  row.tier === "below" ? "oval oval-open" : row.tier === null && track.rows.some((r) => r.tier !== null) ? "oval oval-untested" : "oval";

/** The label over the rows from separate runs. `columns` is how many the table has. */
export const SeparateLabel = ({ columns }: { columns: number }) => (
  <tr className="apart">
    <th scope="rowgroup" colSpan={columns}>
      Run separately
    </th>
  </tr>
);

function Plot({ track, row, scale }: { track: CampaignTrack; row: Row; scale: Scale }) {
  const timed = track.rankBy === "medianMs";
  const value = timed ? (row.medianMs ?? 0) : row.rate;
  const range: readonly [number, number] | null = timed ? (row.p95Ms === null ? null : [value, row.p95Ms]) : row.ci;
  const mid = ROW / 2;
  const box = 12;
  return (
    <svg width="100%" height={ROW} aria-hidden="true" className="plot">
      {scale.ticks.map((t) => (
        <line key={t.x} x1={t.x} x2={t.x} y1={0} y2={ROW} className="rule" />
      ))}
      {range && range[1] > range[0] ? (
        <g className="whisker">
          <line x1={scale.at(range[0])} x2={scale.at(range[1])} y1={mid} y2={mid} />
          {timed ? null : <line x1={scale.at(range[0])} x2={scale.at(range[0])} y1={mid - 5} y2={mid + 5} />}
          <line x1={scale.at(range[1])} x2={scale.at(range[1])} y1={mid - 5} y2={mid + 5} />
        </g>
      ) : null}
      {row.separateRun ? (
        <svg x={scale.at(value)} y={mid} overflow="visible">
          <rect x={-box / 2} y={-box / 2} width={box} height={box} className="oval oval-apart" />
        </svg>
      ) : (
        <ellipse cx={scale.at(value)} cy={mid} rx={6} ry={8.5} className={ovalClass(track, row)} />
      )}
    </svg>
  );
}

export const costText = (track: CampaignTrack, row: Row): string => (row.costUsd === null ? "no figure" : track.cost.label === "per 1,000 pages" ? dollars(row.costUsd) : cents(row.costUsd));

/** One provider's score on one track, for the tables that set many tracks side by side. */
export function ScoreCell({ campaign, track, provider }: { campaign: Campaign; track: CampaignTrack; provider: string }) {
  const at = standing(track, provider);
  const apart = separateByProvider(track).find((p) => p.newest.provider === provider)?.newest;
  const coming = at.kind === "not-run" && underWay(campaign, track, provider) !== null;
  return (
    <td className="num">
      {at.kind === "ranked" ? scoreText(track, at.row) : apart && at.kind === "not-run" ? null : <span className="quiet">{at.kind === "unranked" ? "not ranked" : coming ? "run under way" : "not run"}</span>}
      {apart ? <SeparateScore track={track} row={apart} label="run separately" /> : null}
    </td>
  );
}

export function SeparateScore({ track, row, label }: { track: CampaignTrack; row: Row; label?: string }) {
  const missed = shortfall(track, row);
  return (
    <span className="quiet separate-score">
      {scoreText(track, row)}
      {missed ? <span className="unit">{missed}</span> : null}
      {label ? <span className="unit">{label}</span> : null}
    </span>
  );
}

/** One provider's line in the chart, ranked or from a separate run. */
function ChartRow({ track, row, scale, intervals, id }: { track: CampaignTrack; row: Row; scale: Scale; intervals: boolean; id: string | undefined }) {
  const missed = shortfall(track, row);
  return (
    <tr id={id}>
      <th scope="row">
        <Link href={`/providers/${providerSlug(row.provider)}`}>{providerName(row.provider)}</Link>
        {missed ? <span className="unit missed">{missed}</span> : null}
      </th>
      <td className="plot-cell">
        <Plot track={track} row={row} scale={scale} />
      </td>
      <td className="num score">{scoreText(track, row)}</td>
      {intervals ? <td className="num wide">{ciText(row.ci) ?? "none"}</td> : null}
      <td className="num">{costText(track, row)}</td>
    </tr>
  );
}

/** `brief` is the home page's chart: the key, the report's own caveats and a link. Every other note is on the track page. */
export function RankedChart({ campaign, track, anchor, brief = false }: { campaign: Campaign; track: CampaignTrack; anchor?: string; brief?: boolean }) {
  const rows = ranked(track);
  const apart = separateByProvider(track);
  const scale = scaleOf(track);
  const tiers = rows.some((r) => r.tier !== null);
  const intervals = rows.some((r) => r.ci !== null);
  const missing = absent(campaign, track);
  const stopped = missing.filter((m) => m.stopped);
  const notRun = missing.filter((m) => !m.stopped && m.underWay === null);
  const coming = [...Map.groupBy(missing.filter((m) => !m.stopped && m.underWay !== null), (m) => m.underWay ?? "")];
  const closed = notRun.length ? closedNote(campaign, track) : null;
  const timed = track.rankBy === "medianMs";
  return (
    <figure className="chart" id={anchor}>
      <div className="scroller" tabIndex={0} role="region" aria-label={`${trackName(track.id)} results, ${campaign.name}`}>
        <table className="ranked">
          <caption>
            {track.scoreLabel}, and cost {track.cost.label}. {track.tasks} {track.cost.label === "per 1,000 pages" ? "pages" : "tasks"}{brief ? "" : `, campaign ${campaign.name}`}.
          </caption>
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col" className="plot-head">
                <span className="sr-only">{timed ? "Median call, with a line to the 95th percentile" : "Score on a scale from 0 to 100%"}</span>
                <svg width="100%" height={20} aria-hidden="true">
                  {scale.ticks.map((t) => (
                    <text key={t.x} x={t.x} y={14} textAnchor="middle" className={t.minor ? "tick-minor" : undefined}>
                      {t.label}
                    </text>
                  ))}
                </svg>
              </th>
              <th scope="col" className="num">
                {timed ? "Median" : "Score"}
              </th>
              {intervals ? (
                <th scope="col" className="num wide">
                  95% interval
                </th>
              ) : null}
              <th scope="col" className="num">
                Cost
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <ChartRow key={r.provider} track={track} row={r} scale={scale} intervals={intervals} id={anchor ? `${anchor}-${providerSlug(r.provider)}` : undefined} />
            ))}
          </tbody>
          {apart.length ? (
            <tbody>
              <SeparateLabel columns={intervals ? 5 : 4} />
              {apart.map(({ newest }) => (
                <ChartRow key={newest.provider} track={track} row={newest} scale={scale} intervals={intervals} id={anchor ? `${anchor.replace("ranked", "separate")}-${providerSlug(newest.provider)}` : undefined} />
              ))}
            </tbody>
          ) : null}
        </table>
      </div>
      <figcaption className="chart-notes">
        {tiers ? (
          <p>
            <Key /> Filled, the gap to the best could be chance. <Key kind="oval-open" /> Open, the gap rules out chance.
            {rows.some((r) => r.tier === null) ? (
              <>
                {" "}
                <Key kind="oval-untested" /> Dashed, the gap was not tested.
              </>
            ) : null}
          </p>
        ) : null}
        {brief && !timed ? null : <p>{timed ? "The oval is the median call and the line runs to the 95th percentile." : track.intervalNote}</p>}
        {ownNotes(campaign, track).map((n) => (
          <p key={n}>{n}</p>
        ))}
        {apart.length ? (
          <p>
            <Key kind="oval-apart" /> Run separately, on rebuilt pages and from another machine, so it has no rank.
          </p>
        ) : null}
        {hasHistory(track) ? (
          <p>
            Each row is the provider&apos;s newest run. <Link href={`/${track.id}#runs-${campaign.id}`}>When each one ran, and the runs before it</Link>
          </p>
        ) : null}
        {brief ? null : (
          <>
            {stopped.length ? <p>Not ranked: {stopped.map((s) => `${providerName(s.provider)}, ${s.reason}`).join(". ")}.</p> : null}
            {coming.map(([note, list]) => (
              <p key={note}>
                Run under way: {listText(list.map((m) => providerName(m.provider)))}, on the same tasks. {note}
              </p>
            ))}
            {notRun.length ? (
              <p>
                Not run in this campaign: {listText(notRun.map((m) => providerName(m.provider)))}.{closed ? ` ${closed}` : null}
              </p>
            ) : null}
          </>
        )}
      </figcaption>
    </figure>
  );
}

const Key = ({ kind = "" }: { kind?: string }) => {
  return (
    <svg width="13" height="18" viewBox="0 0 13 18" aria-hidden="true" className="plot key">
      {kind === "oval-apart" ? <rect x="1" y="3.5" width="11" height="11" className={`oval ${kind}`} /> : <ellipse cx="6.5" cy="9" rx="5.2" ry="7.6" className={`oval ${kind}`} />}
    </svg>
  );
};

/** Everything a row holds, for the track page: response rate, time, cost and settings. */
export function DetailTable({ campaign, track }: { campaign: Campaign; track: CampaignTrack }) {
  const rows = ranked(track);
  const agent = rows.some((r) => r.responseRate !== null);
  const recommended = rows.filter((r) => r.recommended);
  const apart = separateByProvider(track).map((p) => p.newest);
  const parts = [...rows, ...apart].filter((r) => r.breakdown.length);
  const line = (r: Row) => (
    <tr key={`${r.provider} ${r.separateRun?.campaign ?? ""}`}>
      <th scope="row">
        {providerName(r.provider)}
      </th>
      <td className="num">{r.successes !== null && Number.isInteger(r.successes) ? `${r.successes} of ${r.tasks}` : scoreText(track, r)}</td>
      {agent ? <td className="num">{r.responseRate === null ? "not checked" : `${Math.round(r.responseRate * 100)}%`}</td> : null}
      <td className="num">{r.medianMs === null ? "not timed" : seconds(r.medianMs)}</td>
      <td className="num">{r.p95Ms === null ? "not timed" : seconds(r.p95Ms)}</td>
      <td className="num">{costText(track, r)}</td>
      <td>{r.settings}</td>
    </tr>
  );
  return (
    <>
      <div className="scroller" tabIndex={0} role="region" aria-label={`${trackName(track.id)} details, ${campaign.name}`}>
        <table className="plain">
          <caption>The same rows, with time and settings.</caption>
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col" className="num">{track.scoreLabel}</th>
              {agent ? <th scope="col" className="num">Response held the answers</th> : null}
              <th scope="col" className="num">Median time</th>
              <th scope="col" className="num">95th percentile</th>
              <th scope="col" className="num">Cost {track.cost.label}</th>
              <th scope="col">Settings</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(line)}
          </tbody>
          {apart.length ? (
            <tbody>
              <SeparateLabel columns={agent ? 7 : 6} />
              {apart.map(line)}
            </tbody>
          ) : null}
        </table>
      </div>
      <p className="section-note">{track.cost.note}</p>
      {recommended.length ? (
        <p className="section-note">
          With the settings each provider&apos;s docs recommend, on the same tasks:{" "}
          {listText(recommended.map((r) => `${providerName(r.provider)} ${Math.round((r.recommended?.rate ?? 0) * 100)}%`))}.
        </p>
      ) : null}
      {parts.length ? (
        <ul className="breakdown">
          {parts.map((r) => (
            <li key={`${r.provider} ${r.separateRun?.campaign ?? ""}`}>
              {`${providerName(r.provider)}${r.separateRun ? ", run separately" : ""}`}: {r.breakdown.map((b) => `${b.name} ${b.pass} of ${b.total}`).join(", ")}.
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/**
 * The record behind a chart: every run of each provider that was measured after the rest of the track, with its date,
 * what it scored and what differed. The chart shows the newest of them and links here.
 */
export function RunHistory({ campaign, track }: { campaign: Campaign; track: CampaignTrack }) {
  const runs = history(track);
  if (!runs.length) return null;
  const own = new Set(ownNotes(campaign, track));
  const notes = [
    ...ranked(track).flatMap((r) => (r.laterRun ? [`${providerName(r.provider)}, ${day(r.laterRun.date)}. ${r.laterRun.note}`] : [])),
    ...separateNotes(track).map((n) => n.text),
    ...track.notes.filter((n) => !own.has(n)),
  ];
  return (
    <section id={`runs-${campaign.id}`} aria-labelledby={`runs-${campaign.id}-title`} className="run-history">
      <h3 id={`runs-${campaign.id}-title`}>Runs behind this chart</h3>
      <p className="section-note">Rows not listed here were measured on {day(track.date)}, in run {track.campaign}.</p>
      <div className="scroller" tabIndex={0} role="region" aria-label={`Runs on ${trackName(track.id)}, ${campaign.name}`}>
        <table className="plain">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col">Measured</th>
              <th scope="col">In the chart</th>
              <th scope="col" className="num">Score</th>
              <th scope="col" className="num">95% interval</th>
              <th scope="col" className="num">Median time</th>
              <th scope="col" className="num">Cost</th>
            </tr>
          </thead>
          <tbody>
            {runs.map(({ row, date, run, shown }) => (
              <tr key={`${row.provider} ${run}`}>
                <th scope="row">{providerName(row.provider)}</th>
                <td>
                  {shortDay(date)}
                  <span className="unit quiet">{run}</span>
                </td>
                <td>{shown ? "Yes" : <span className="quiet">Replaced</span>}</td>
                <td className="num">
                  {scoreText(track, row)}
                  {row.successes !== null && Number.isInteger(row.successes) ? <span className="unit">{`${row.successes} of ${row.tasks}`}</span> : null}
                </td>
                <td className="num">{ciText(row.ci) ?? "none"}</td>
                <td className="num">{row.medianMs === null ? "not timed" : seconds(row.medianMs)}</td>
                <td className="num">{costText(track, row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="chart-notes">
        {notes.map((n) => (
          <p key={n}>{n}</p>
        ))}
      </div>
    </section>
  );
}
