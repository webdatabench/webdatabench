import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string): string => readFileSync(`${site}${path}`, "utf8");
const css = read("app/globals.css");

/** The body of the one rule that opens with `head`, up to its closing brace at the same indent. */
function block(head: string): string {
  const at = css.indexOf(head);
  assert.ok(at >= 0, `${head} is missing`);
  assert.equal(css.indexOf(head, at + 1), -1, `${head} appears twice`);
  const indent = /^ */.exec(css.slice(css.lastIndexOf("\n", at) + 1))?.[0] ?? "";
  const start = at + head.length;
  const end = css.indexOf(`\n${indent}}\n`, start);
  assert.ok(end > start, `${head} is not closed`);
  return css.slice(start, end);
}

test("the home page fits 375x553 through one short-phone query that 390x664 never meets", () => {
  const query = "@media (max-width: 30rem) and (max-height: 37rem) {";
  const rules = block(query);
  assert.ok(375 / 16 <= 30 && 553 / 16 <= 37, "375x553 is inside the query");
  assert.ok(664 / 16 > 37, "390x664 is outside the query");
  assert.ok(739 / 16 > 37, "430x739 is outside the query");
  // It spaces and sizes. It never hides a row, a link or a word, and never clips the page.
  for (const banned of ["display: none", "overflow", "visibility", "position: absolute", "content-visibility"]) assert.ok(!rules.includes(banned), banned);
  // Every tap target the home page has stays 24px or more.
  for (const [, px] of rules.matchAll(/min-height:\s*(\d+)px/g)) assert.ok(Number(px) >= 24, `min-height ${px}px`);
  // The chart keeps all of its rows: its height is still worked out from the row count.
  assert.match(rules, /\.marking-sheet \{\s*min-height: calc\(var\(--rows\) \* 15px \+ 26px\);/);
  // The sizes that stay in the type scale: the h1 at 1.5rem, the sentence at 0.9375rem, the chart at 0.82rem.
  assert.match(rules, /\.home h1 \{\s*font-size: 1\.5rem;/);
  assert.match(rules, /font-size: 0\.9375rem;/);
});
