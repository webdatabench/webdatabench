import Link from "next/link";
import type { Campaign, CampaignTrack, Row } from "@/lib/campaign-schema";
import { providerName, providerSlug, ranked, scoreText, trackName } from "@/lib/campaigns";
import { cents, ciText, day, dollars, listText, seconds } from "@/lib/format";

/**
 * One track of one campaign, ranked. A table whose second column is drawn: each provider's score as a pencilled oval on
 * a ruled scale, with its 95% interval as a line through it. Every provider is drawn the same way.
 */

const ROW = 40;

/** Scale for tracks ranked by time: whole steps that hold the slowest 95th percentile. */
function timeScale(track: CampaignTrack): { max: number; step: number } {
  const top = Math.max(...track.rows.flatMap((r) => [r.p95Ms ?? 0, r.medianMs ?? 0]));
  const step = [250, 500, 1000, 2000, 5000, 10_000, 20_000, 60_000].find((s) => top / s <= 5) ?? 120_000;
  return { max: Math.ceil(top / step) * step, step };
}

type Scale = { at: (v: number) => string; ticks: { x: string; label: string; minor: boolean }[] };
function scaleOf(track: CampaignTrack): Scale {
  // 3% of air on each side keeps the ovals at 0 and 100 whole.
  const place = (share: number): string => `${(3 + share * 94).toFixed(3)}%`;
  if (track.rankBy === "medianMs") {
    const { max, step } = timeScale(track);
    return { at: (v) => place(v / max), ticks: Array.from({ length: max / step + 1 }, (_, i) => ({ x: place((i * step) / max), label: `${(i * step) / 1000}${i * step === max ? " s" : ""}`, minor: i % 2 === 1 && i * step !== max })) };
  }
  return { at: (v) => place(v), ticks: [0, 0.25, 0.5, 0.75, 1].map((v) => ({ x: place(v), label: v === 1 ? "100%" : String(v * 100), minor: v === 0.25 || v === 0.75 })) };
}

/** Filled, open, or dashed when the chart has tiers and this row's gap was never tested. */
const ovalClass = (track: CampaignTrack, row: Row): string =>
  row.tier === "below" ? "oval oval-open" : row.tier === null && track.rows.some((r) => r.tier !== null) ? "oval oval-untested" : "oval";

function Plot({ track, row, scale }: { track: CampaignTrack; row: Row; scale: Scale }) {
  const timed = track.rankBy === "medianMs";
  const value = timed ? (row.medianMs ?? 0) : row.rate;
  const range: readonly [number, number] | null = timed ? (row.p95Ms === null ? null : [value, row.p95Ms]) : row.ci;
  const mid = ROW / 2;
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
      <ellipse cx={scale.at(value)} cy={mid} rx={6} ry={8.5} className={ovalClass(track, row)} />
    </svg>
  );
}

const costText = (track: CampaignTrack, row: Row): string => (row.costUsd === null ? "no figure" : track.cost.label === "per 1,000 pages" ? dollars(row.costUsd) : cents(row.costUsd));

/** Every provider the campaign names that has no row here, with the reason when the run recorded one. */
export function absent(campaign: Campaign, track: CampaignTrack): { provider: string; reason: string | null; stopped: boolean }[] {
  const has = new Set(track.rows.map((r) => r.provider));
  const stopped = new Map(track.unranked.map((u) => [u.provider, u.reason]));
  const why = new Map(track.notRun.map((n) => [n.provider, n.reason]));
  return campaign.providers
    .filter((p) => !has.has(p.id))
    .map((p) => ({ provider: p.id, reason: stopped.get(p.id) ?? why.get(p.id) ?? null, stopped: stopped.has(p.id) }))
    .sort((a, b) => providerName(a.provider).localeCompare(providerName(b.provider), "en"));
}

export function RankedChart({ campaign, track, anchor, notes = true }: { campaign: Campaign; track: CampaignTrack; anchor?: string; notes?: boolean }) {
  const rows = ranked(track);
  const scale = scaleOf(track);
  const tiers = rows.some((r) => r.tier !== null);
  const intervals = rows.some((r) => r.ci !== null);
  const later = rows.filter((r) => r.laterRun);
  const missing = absent(campaign, track);
  const stopped = missing.filter((m) => m.stopped);
  const notRun = missing.filter((m) => !m.stopped);
  const timed = track.rankBy === "medianMs";
  return (
    <figure className="chart" id={anchor}>
      <div className="scroller" tabIndex={0} role="region" aria-label={`${trackName(track.id)} results, ${campaign.name}`}>
        <table className="ranked">
          <caption>
            {track.scoreLabel}, and cost {track.cost.label}. Campaign {campaign.name}, run {track.campaign}, {day(track.date)}, {track.tasks} {track.cost.label === "per 1,000 pages" ? "pages" : "tasks"}.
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
              <tr key={r.provider} id={anchor ? `${anchor}-${providerSlug(r.provider)}` : undefined}>
                <th scope="row">
                  <Link href={`/providers/${providerSlug(r.provider)}`}>{providerName(r.provider)}</Link>
                  {r.laterRun ? <span className="dagger" aria-label="later run">†</span> : null}
                </th>
                <td className="plot-cell">
                  <Plot track={track} row={r} scale={scale} />
                </td>
                <td className="num score">{scoreText(track, r)}</td>
                {intervals ? <td className="num wide">{ciText(r.ci) ?? "none"}</td> : null}
                <td className="num">{costText(track, r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {notes ? (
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
          <p>{timed ? "The oval is the median call and the line runs to the 95th percentile." : track.intervalNote}</p>
          {later.map((r) => (
            <p key={r.provider}>
              † {providerName(r.provider)}, later run on {day(r.laterRun?.date ?? "")}, campaign {r.laterRun?.campaign}. {r.laterRun?.note}
            </p>
          ))}
          {stopped.length ? <p>Not ranked: {stopped.map((s) => `${providerName(s.provider)}, ${s.reason}`).join(". ")}.</p> : null}
          {notRun.length ? <p>Not run in this campaign: {listText(notRun.map((m) => providerName(m.provider)))}.</p> : null}
        </figcaption>
      ) : null}
    </figure>
  );
}

const Key = ({ kind = "" }: { kind?: string }) => (
  <svg width="13" height="18" viewBox="0 0 13 18" aria-hidden="true" className="plot key">
    <ellipse cx="6.5" cy="9" rx="5.2" ry="7.6" className={`oval ${kind}`} />
  </svg>
);

/** Everything a row holds, for the track page: response rate, time, cost and settings. */
export function DetailTable({ campaign, track }: { campaign: Campaign; track: CampaignTrack }) {
  const rows = ranked(track);
  const agent = rows.some((r) => r.responseRate !== null);
  const recommended = rows.filter((r) => r.recommended);
  const parts = rows.filter((r) => r.breakdown.length);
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
            {rows.map((r) => (
              <tr key={r.provider}>
                <th scope="row">
                  {providerName(r.provider)}
                  {r.laterRun ? "†" : ""}
                </th>
                <td className="num">{r.successes !== null && Number.isInteger(r.successes) ? `${r.successes} of ${r.tasks}` : scoreText(track, r)}</td>
                {agent ? <td className="num">{r.responseRate === null ? "not checked" : `${Math.round(r.responseRate * 100)}%`}</td> : null}
                <td className="num">{r.medianMs === null ? "not timed" : seconds(r.medianMs)}</td>
                <td className="num">{r.p95Ms === null ? "not timed" : seconds(r.p95Ms)}</td>
                <td className="num">{costText(track, r)}</td>
                <td>{r.settings}</td>
              </tr>
            ))}
          </tbody>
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
            <li key={r.provider}>
              {providerName(r.provider)}: {r.breakdown.map((b) => `${b.name} ${b.pass} of ${b.total}`).join(", ")}.
            </li>
          ))}
        </ul>
      ) : null}
      {track.notes.length ? <p className="section-note">{track.notes.join(" ")}</p> : null}
    </>
  );
}
