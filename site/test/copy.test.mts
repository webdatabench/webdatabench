import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { campaigns, latest, trackIds } from "@/lib/campaigns";
import { faqs } from "@/lib/faq";
import { llmsText } from "@/lib/llms";
import { MAINTAINED_BY, pages } from "@/lib/site";
import { updates } from "@/lib/updates";

const site = fileURLToPath(new URL("../", import.meta.url));
const sources = (dir: string): string[] => readdirSync(`${site}${dir}`, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f}`);
const read = (path: string): string => readFileSync(`${site}${path}`, "utf8");

test("no dash separators or curly quotes in the site's own words", () => {
  const files = [...sources("app"), ...sources("src/components/ds"), "src/lib/faq.ts", "src/lib/updates.ts", "src/lib/site.ts", "src/lib/llms.ts", "src/lib/campaigns.ts", "src/lib/addons.ts", "src/data/updates.json", "src/data/site.json", "src/data/tracks.json", "scripts/campaigns.mts"];
  for (const f of files) assert.doesNotMatch(read(f), /[–—‘’“”]/, f);
  for (const c of campaigns) assert.doesNotMatch(c.about.join(" ") + c.tracks.map((t) => t.scoreNote + t.intervalNote + t.cost.note).join(" "), /[–—]/, c.id);
});

test("the footer says how the bench is run", () => {
  assert.match(MAINTAINED_BY, campaigns.some((c) => c.tracks.some((t) => t.rows.some((r) => r.separateRun))) ? /^Every ranked provider runs the same tasks and grader\./ : /^Every provider runs the same tasks and grader\./);
  assert.ok(read("src/components/ds/shell.tsx").includes("{MAINTAINED_BY}"));
});

test("Spider gets no styling of its own", () => {
  assert.doesNotMatch(read("app/globals.css") + read("src/components/ds/chart.tsx") + read("src/components/ds/sheet.tsx"), /spider/i);
});

test("llms.txt links every campaign file and every track", () => {
  const text = llmsText();
  for (const c of campaigns) assert.ok(text.includes(`/data/${c.id}.json`), c.id);
  for (const id of trackIds) assert.ok(text.includes(`(https://webdatabench.org/${id})`), id);
  assert.doesNotMatch(text, /[–—]/);
});

test("the sitemap holds each address once, and social cards exist for the pages that name one", () => {
  const paths = pages().map((p) => p.path);
  assert.equal(new Set(paths).size, paths.length);
  for (const card of ["home", "campaign", ...latest.tracks.map((t) => t.id)]) assert.ok(existsSync(`${site}public/og/${card}.png`), `public/og/${card}.png. Run: node site/scripts/og.mjs`);
});

test("changelog and questions point at pages that exist", () => {
  const known = new Set(pages().map((p) => p.path));
  for (const href of [...updates.map((u) => u.href), ...faqs.flatMap((f) => (f.link ? [f.link.href] : []))]) if (href.startsWith("/")) assert.ok(known.has(href.split("#")[0] ?? ""), href);
});
