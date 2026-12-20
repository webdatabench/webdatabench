---
name: Web Data Bench
colors:
  paper: "#fdfefd"
  sheet: "#eef7f2"
  ink: "#18211d"
  soft: "#47544d"
  form: "#0a6b4f"
  rule: "#a9d3c2"
  rule-strong: "#4e9d82"
colors-dark:
  paper: "#0f1512"
  sheet: "#16211b"
  ink: "#e7efea"
  soft: "#aebbb4"
  form: "#74cfae"
  rule: "#2a4a3d"
  rule-strong: "#3f7f69"
typography:
  text: Atkinson Hyperlegible Next
  data: Atkinson Hyperlegible Mono
---

# Design

The site is a machine-read answer sheet. White stock, rules and boxes printed in form green, marks in pencil. The
tokens live in `app/globals.css`.

## The home page

One screen that never scrolls, at 390x664 and up, and at 375x553 (a phone with the browser bars up) through a short-phone query that only spaces and sizes. The heading takes the top band, with one sentence, one filled button
to the results and one quiet link to the method beside it on a wide screen and under it on a phone. The rest of the
screen is one chart, `src/components/ds/marking.tsx`: the featured campaign's agent tracks, one at a time, ranked and
marked as on the results page, between two form-green rules. Each row keeps a black timing mark in the margin, and a
track with fewer rows keeps its blank ruled lines, so the sheet holds one shape as it steps. The rows share whatever
height the window leaves; nothing is clipped. A one-line footer says who maintains the bench and links to how to
dispute a score.

The server renders the first track as a whole frame, so the page is complete with no script. The script steps to the
next track every few seconds, holds while the pointer or focus is on the chart and while the tab is hidden, shows Pause
and Next, and never moves under reduced motion. Frames swap with no transition, and no CSS animation runs.

## The results page

`/results` holds everything the home page held before 2026-12-20, under the same anchors: the featured campaign's
charts first, then one task from each track as the answer sheet (one table, a row per track, the key written one
character to a box, the last column linking to that track's chart), the rate limits, the API tracks, the newest
campaign, the reading notes and the agent lines. The home page forwards an old anchor to it.

## Charts

`src/components/ds/chart.tsx` draws every ranking as a table with a ruled SVG scale. A score is an oval and its 95%
interval is a line through it.

- Filled: the gap to the best provider could be chance.
- Open: the gap rules out chance.
- Dashed: the chart has tiers and this row's gap was not tested.
- Box: the row comes from a separate run on rebuilt pages. It sits below the ranked rows under "Run separately", with no
  rank and no tier, and the note under the chart says what differs. If the provider ran separately more than once, the
  newest run is the row. Each earlier run is a smaller, dated line under it with its own score.

A provider whose run is under way has no row and no mark. The notes under the chart name it on a "Run under way" line,
apart from the providers not run.

State is shown by the mark, never by colour. Each caption names the campaign, the run and the date. A row measured later
carries a dagger and a dated note. No provider has its own colour, badge or position. `test/copy.test.mts` fails if the
styles ever name one.

## Type

Atkinson Hyperlegible was drawn so that no character can be mistaken for another. The text face sets prose and tables.
The mono sets task ids, keys and scores, and nothing else. Prose lines stop near 70 characters.

## Refused

Split heroes, stat strips, eyebrow labels, icon cards, gradients, shadows, tilted boxes and illustration. Motion, except the home chart stepping on its timer.
