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

## The intro

One table, full width, under a two-line heading: a row per agent track with a real task id, what the agent had to
return, and the key written one character to a box. A black timing mark sits in the margin beside each row. The last
column links to the ranked chart that track resolves into. The charts are the featured campaign's, which
`src/data/site.json` names, and one sentence under the table says why it is shown first. Keep it one composition. No buttons, cards or figures beside
the heading.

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

Split heroes, stat strips, eyebrow labels, icon cards, gradients, shadows, tilted boxes, illustration and motion.
