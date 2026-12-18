import Link from "next/link";
import { providerName, providerSlug } from "@/lib/campaigns";
import { listText } from "@/lib/format";
import { rateLimits, type PerMinute } from "@/lib/rate-limits";

/**
 * Published rate limits, drawn like the score charts: a filled oval at the first paid plan, an open one at the highest
 * plan sold without a sales call, and a line between. The scale is logarithmic, because the limits span 250 to 80,000.
 */

const ROW = 46;
const [LOW, HIGH] = [100, 100_000];
const at = (perMinute: number): string => `${(3 + (Math.log10(perMinute / LOW) / Math.log10(HIGH / LOW)) * 94).toFixed(3)}%`;
const TICKS = [
  { value: 100, label: "100" },
  { value: 1000, label: "1,000" },
  { value: 10_000, label: "10,000" },
  { value: 100_000, label: "100,000" },
] as const;
const number = (n: number): string => n.toLocaleString("en-US");

function Plot({ row }: { row: PerMinute }) {
  const [first, top] = [row.first.perMinute, row.top.perMinute];
  return (
    <svg width="100%" height={ROW} aria-hidden="true" className="plot">
      {TICKS.map((t) => (
        <line key={t.value} x1={at(t.value)} x2={at(t.value)} y1={0} y2={ROW} className="rule" />
      ))}
      {top > first ? (
        <>
          <g className="whisker">
            <line x1={at(first)} x2={at(top)} y1={ROW / 2} y2={ROW / 2} />
          </g>
          <ellipse cx={at(top)} cy={ROW / 2} rx={6} ry={8.5} className="oval oval-open" />
        </>
      ) : null}
      <ellipse cx={at(first)} cy={ROW / 2} rx={6} ry={8.5} className="oval" />
    </svg>
  );
}

export function RateLimits() {
  const { perMinute, atOnce, unpublished } = rateLimits;
  return (
    <section id="rate-limits" aria-labelledby="rate-limits-title" className="section">
      <h2 id="rate-limits-title">Rate limits</h2>
      <p className="section-note">How many requests a minute each provider says you can send, on the first paid plan and on the highest plan you can buy without talking to sales.</p>
      <figure className="chart">
        <div className="scroller" tabIndex={0} role="region" aria-label="Published rate limits by provider">
          <table className="ranked limits">
            <caption>Requests a minute, as published. Highest first.</caption>
            <thead>
              <tr>
                <th scope="col">Provider</th>
                <th scope="col" className="plot-head">
                  <span className="sr-only">Both limits on a scale from 100 to 100,000, where each step is ten times the last</span>
                  <svg width="100%" height={20} aria-hidden="true">
                    {TICKS.map((t) => (
                      <text key={t.value} x={at(t.value)} y={14} textAnchor="middle">
                        {t.label}
                      </text>
                    ))}
                  </svg>
                </th>
                <th scope="col" className="num">First paid plan</th>
                <th scope="col" className="num">Highest plan</th>
              </tr>
            </thead>
            <tbody>
              {perMinute.map((r) => (
                <tr key={r.provider} id={`rate-limits-${providerSlug(r.provider)}`}>
                  <th scope="row">
                    <Link href={`/providers/${providerSlug(r.provider)}`}>{providerName(r.provider)}</Link>
                  </th>
                  <td className="plot-cell">
                    <Plot row={r} />
                  </td>
                  {[r.first, r.top].map((limit, i) => (
                    <td key={i ? "top" : "first"} className="num">
                      <a href={r.url} title={limit.printed} className="limit">
                        {number(limit.perMinute)}
                      </a>
                      <span className="unit quiet">{limit.plan}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <figcaption className="chart-notes">
          <p>
            These are published limits, not speeds we measured. Each number links to the provider&apos;s own page. We used its scrape or fetch limit, or search where it has no other. Limits printed per second are multiplied by 60.
          </p>
          <p>
            Some plans count requests running at once, which does not convert to a minute:{" "}
            {atOnce.map((r, i) => (
              <span key={r.provider}>
                {i ? ", " : ""}
                <a href={r.url}>{providerName(r.provider)}</a> {r.first.requests} to {r.top.requests}
              </span>
            ))}
            , and Spider&apos;s Unlimited plan, by the number you buy.
          </p>
          {unpublished.length ? <p>No public figure for paid accounts: {listText(unpublished.map((r) => providerName(r.provider)))}.</p> : null}
        </figcaption>
      </figure>
    </section>
  );
}
