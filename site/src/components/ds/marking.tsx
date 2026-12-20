"use client";

import { type CSSProperties, useEffect, useState } from "react";

/**
 * The home page's centrepiece: the featured campaign's agent tracks, one ranked chart at a time, marked the way the
 * charts on the results page are. The server renders the first track as a complete frame, so the page is whole with
 * no script. With script on it steps to the next track on a timer, holds while the pointer or keyboard focus is on it
 * and while the tab is hidden, and never moves under prefers-reduced-motion. Pause and Next are always offered once
 * the script runs. Row order is the order the results page uses; nothing here reorders or styles a provider.
 */

export type MarkRow = {
  provider: string;
  name: string;
  at: string;
  range: readonly [string, string] | null;
  capLow: boolean;
  score: string;
  cost: string;
  missed: string | null;
  mark: string;
  apart: boolean;
};

export type Frame = {
  id: string;
  name: string;
  does: string;
  size: string;
  cost: string;
  caption: string;
  scaleLabel: string;
  scoreHead: string;
  ticks: readonly { x: string; label: string; minor: boolean }[];
  rows: readonly MarkRow[];
  apart: readonly MarkRow[];
  key: readonly { kind: string; text: string; short: string }[];
};

const STEP_MS = 3800;

function Mark({ row }: { row: MarkRow }) {
  return row.apart ? (
    <svg x={row.at} y="50%" overflow="visible">
      <rect x={-5.5} y={-5.5} width={11} height={11} className="oval oval-apart" />
    </svg>
  ) : (
    <ellipse cx={row.at} cy="50%" rx={5.5} ry={7.5} className={row.mark} />
  );
}

function Line({ frame, row }: { frame: Frame; row: MarkRow }) {
  return (
    <tr>
      <th scope="row">
        {row.name}
        {row.missed ? <span className="unit">{row.missed}</span> : null}
      </th>
      <td className="marks-plot">
        <svg width="100%" aria-hidden="true" className="plot">
          {frame.ticks.map((t) => (
            <line key={t.x} x1={t.x} x2={t.x} y1="0" y2="100%" className="rule" />
          ))}
          {row.range ? (
            <g className="whisker">
              <line x1={row.range[0]} x2={row.range[1]} y1="50%" y2="50%" />
              {row.capLow ? <line x1={row.range[0]} x2={row.range[0]} y1="30%" y2="70%" /> : null}
              <line x1={row.range[1]} x2={row.range[1]} y1="30%" y2="70%" />
            </g>
          ) : null}
          <Mark row={row} />
        </svg>
      </td>
      <td className="num score">{row.score}</td>
      <td className="num marks-cost">{row.cost}</td>
    </tr>
  );
}

function Sheet({ frame, shown, rows }: { frame: Frame; shown: boolean; rows: number }) {
  // A track with fewer rows than the longest keeps its blank lines, as an answer sheet does, so the chart holds one shape.
  const blank = Math.max(0, rows - frame.rows.length - (frame.apart.length ? frame.apart.length + 1 : 0));
  return (
    <table className="marks" data-frame={frame.id} hidden={!shown}>
      <caption className="sr-only">{frame.caption}</caption>
      <thead>
        <tr>
          <th scope="col">Provider</th>
          <th scope="col" className="marks-plot">
            <span className="sr-only">{frame.scaleLabel}</span>
            <svg width="100%" height={18} aria-hidden="true">
              {frame.ticks.map((t) => (
                <text key={t.x} x={t.x} y={13} textAnchor="middle" className={t.minor ? "tick-minor" : undefined}>
                  {t.label}
                </text>
              ))}
            </svg>
          </th>
          <th scope="col" className="num">
            {frame.scoreHead}
          </th>
          <th scope="col" className="num marks-cost">
            Cost
          </th>
        </tr>
      </thead>
      <tbody>
        {frame.rows.map((r) => (
          <Line key={r.provider} frame={frame} row={r} />
        ))}
      </tbody>
      {frame.apart.length ? (
        <tbody>
          <tr className="apart">
            <th scope="rowgroup" colSpan={4}>
              Run separately
            </th>
          </tr>
          {frame.apart.map((r) => (
            <Line key={r.provider} frame={frame} row={r} />
          ))}
        </tbody>
      ) : null}
      {blank ? (
        <tbody aria-hidden="true" className="blank">
          {Array.from({ length: blank }, (_, i) => (
            <tr key={i}>
              <th />
              <td className="marks-plot">
                <svg width="100%" className="plot">
                  {frame.ticks.map((t) => (
                    <line key={t.x} x1={t.x} x2={t.x} y1="0" y2="100%" className="rule" />
                  ))}
                </svg>
              </td>
              <td />
              <td className="marks-cost" />
            </tr>
          ))}
        </tbody>
      ) : null}
    </table>
  );
}

function KeyMark({ kind }: { kind: string }) {
  return (
    <svg width="12" height="16" viewBox="0 0 12 16" aria-hidden="true" className="plot key">
      {kind === "oval-apart" ? <rect x="1" y="3" width="10" height="10" className={`oval ${kind}`} /> : <ellipse cx="6" cy="8" rx="4.8" ry="6.8" className={`oval ${kind}`} />}
    </svg>
  );
}

export function Marking({ frames, rows, label }: { frames: readonly Frame[]; rows: number; label: string }) {
  const [at, setAt] = useState(0);
  const [live, setLive] = useState(false);
  const [still, setStill] = useState(false);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    setLive(true);
    // The home page used to hold every chart. Its old anchors now live on the results page.
    const id = decodeURIComponent(location.hash.slice(1));
    if (id && !document.getElementById(id)) location.replace(`/results${location.hash}`);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    const onMotion = () => setStill(reduce.matches);
    const onVisible = () => setHidden(document.hidden);
    onMotion();
    onVisible();
    reduce.addEventListener("change", onMotion);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      reduce.removeEventListener("change", onMotion);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const playing = live && !still && !paused && frames.length > 1;
  useEffect(() => {
    if (!playing || held || hidden) return;
    const timer = setTimeout(() => setAt((i) => (i + 1) % frames.length), STEP_MS);
    return () => clearTimeout(timer);
  }, [playing, held, hidden, at, frames.length]);

  const frame = frames[at] ?? frames[0];
  if (!frame) return null;
  return (
    <figure
      className="marking"
      aria-label={label}
      style={{ "--rows": rows } as CSSProperties}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHeld(false);
      }}
    >
      <div className="marking-head">
        <p className="marking-title" aria-hidden="true">
          <b>{frame.name}</b> <span className="marking-does">{frame.does}</span> <span className="marking-size">
            {frame.size}
            <span className="marks-cost">, cost {frame.cost}</span>
          </span>
        </p>
        <div className={live ? "marking-controls" : "marking-controls is-off"}>
          <span className="marking-step" aria-hidden="true">
            {at + 1} of {frames.length}
          </span>
          <button type="button" data-pause className={still ? "is-off" : undefined} aria-pressed={paused} onClick={() => setPaused((p) => !p)}>
            {paused ? "Play" : "Pause"}
          </button>
          <button type="button" onClick={() => setAt((i) => (i + 1) % frames.length)} aria-label={`Next track, ${frames[(at + 1) % frames.length]?.name ?? ""}`}>
            Next
          </button>
        </div>
      </div>
      <div className="marking-sheet">
        {frames.map((f, i) => (
          <Sheet key={f.id} frame={f} shown={i === at} rows={rows} />
        ))}
      </div>
      <p className="marking-key">
        {frame.key.map((k) => (
          <span key={k.kind}>
            <KeyMark kind={k.kind} /> <span className="key-long">{k.text}</span>
            <span className="key-short">{k.short}</span>
          </span>
        ))}
      </p>
    </figure>
  );
}
