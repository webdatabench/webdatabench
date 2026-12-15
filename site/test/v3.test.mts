import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { boardRows, byName, labelTier, v3, V3_RESULTS_DIR, v3Schema, type V3 } from "@/lib/v3";

/** The default-lane fairness entry for one provider, parsed the way the site parses its own. */
const fairnessEntryOf = (summary: unknown, provider: string) => {
  const parsed = v3Schema.shape.summary.shape.fairness.parse((summary as { fairness: unknown }).fairness);
  return parsed.entries.find((e) => e.provider === provider && e.lane === "default");
};

const root = new URL("../../", import.meta.url);
const text = (path: string): string => readFileSync(new URL(path, root), "utf8");

/** Providers whose results never appear on the public site (ops/public-export.mjs WITHHELD). */
const WITHHELD = ["parallel"];

test("the site's v3 summary is the run's rows, summarized by the report's own code", async () => {
  const { summarizeV3, v3RowsSchema } = await import(new URL("measure/v3.ts", root).href);
  const { summarizeFairness } = await import(new URL("measure/v3-fair.ts", root).href);
  const report = text(`${V3_RESULTS_DIR}/report/summary-v3.json`);
  assert.equal(v3.inputs.summarySha256, createHash("sha256").update(report).digest("hex"));
  assert.ok(v3.runId.endsWith(`-${v3.phase}`), `${v3.runId} is a ${v3.phase} run`);
  const rows = v3RowsSchema.parse(JSON.parse(text(`${V3_RESULTS_DIR}/v3-rows.json`)));
  // A rerun's provider leaves the main run's rows before they are summarized; nothing else changes.
  const gone = v3.rerun?.provider;
  const keep = <T extends { provider: string }>(list: readonly T[]): T[] => list.filter((x) => x.provider !== gone);
  const shown = gone ? v3RowsSchema.parse({ ...rows, attempts: keep(rows.attempts), raws: keep(rows.raws), spend: keep(rows.spend), roster: keep(rows.roster) }) : rows;
  const expected = { ...summarizeV3(shown), fairness: summarizeFairness(shown) };
  expected.notRun = expected.notRun.filter((n: { provider: string }) => !WITHHELD.includes(n.provider));
  assert.deepEqual(v3.summary, v3Schema.shape.summary.parse(JSON.parse(JSON.stringify(expected))));
});

test("no withheld provider appears anywhere in the site's v3 data", () => {
  const data = text("site/src/data/v3.json").toLowerCase();
  for (const p of WITHHELD) assert.ok(!data.includes(p), `${p} is in v3.json`);
});

test("a rerun replaces its provider everywhere and comes from a campaign derived from this one", () => {
  const r = v3.rerun;
  assert.ok(r, "v3.1 shows Browserbase from its rerun");
  assert.deepEqual([r.provider, r.campaign, r.runId], ["browserbase", "20261125c", "wb-v3-20261125c-core"]);
  assert.deepEqual([r.raw.successes, r.raw.tasks], [21, 59]);
  const at = text(`results/${r.runId}/windows.jsonl`)
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => (JSON.parse(l) as { at: string }).at)
    .sort();
  assert.deepEqual([r.firstWindowAt, r.lastWindowAt], [at[0], at.at(-1)]);
  const freeze = JSON.parse(text(`results/campaign-v3/${r.campaign}/freeze-manifest.json`));
  assert.equal(freeze.derivedFrom.campaign, v3.campaign);
  const s = v3.summary;
  assert.ok(!s.headline.some((h) => h.provider === r.provider));
  assert.ok(!s.labels.some((l) => l.providers.some((p) => p.provider === r.provider)));
  assert.ok(!s.fairness.entries.some((e) => e.provider === r.provider));
  assert.ok(!s.fairness.lanes.some((l) => [...l.raw, ...l.agent].some((p) => p.provider === r.provider)));
  const rerunSummary = JSON.parse(text(`results/${r.runId}/report/summary-v3.json`));
  assert.deepEqual(r.entry, fairnessEntryOf(rerunSummary, r.provider));
  assert.equal(r.raw.tasks, s.fairness.rawTasks);
});

test("providers not run in v3 have no v3 score of any kind", () => {
  for (const n of v3.summary.notRun) {
    assert.ok(!v3.summary.fairness.entries.some((e) => e.provider === n.provider));
    assert.notEqual(v3.rerun?.provider, n.provider);
  }
});

test("an interval crossing zero is an unresolved difference, and its provider stays in the top tier", () => {
  for (const g of v3.summary.gaps) {
    const [lo, hi] = g.operatorCi;
    if (lo === null || hi === null) continue;
    assert.equal(g.verdict === "unresolved difference", lo <= 0 && hi >= 0, `${g.provider}: ${lo} to ${hi} is ${g.verdict}`);
    if (g.verdict === "unresolved difference") assert.equal(v3.summary.headline.find((h) => h.provider === g.provider)?.tier, "top");
  }
});

test("counts-only labels have no intervals, no gaps and list providers alphabetically", () => {
  for (const l of v3.summary.labels.filter((x) => x.inference === "counts-only")) {
    assert.deepEqual(l.gaps, []);
    assert.ok(l.providers.every((p) => p.operatorCi.every((x) => x === null) && p.platformCi.every((x) => x === null)));
    const ids = l.providers.map((p) => p.provider);
    assert.deepEqual(byName(ids), [...ids].sort(), `${l.label}: id order and display-name order agree`);
  }
});

test("providers that were not run are named with a reason and have no scores", () => {
  assert.ok(v3.summary.notRun.length > 0);
  for (const p of v3.summary.notRun) {
    assert.ok(p.reason.length > 0);
    // An add-on run leaves the provider on the campaign's own not-run list and marks it as run later.
    assert.equal(v3.providers.find((x) => x.id === p.provider)?.status, v3.addons.some((a) => a.provider === p.provider) ? "run-later" : "not-run");
    assert.ok(!v3.summary.headline.some((h) => h.provider === p.provider));
  }
  for (const h of v3.summary.headline) assert.equal(v3.providers.find((p) => p.id === h.provider)?.status, "run");
});

test("a not-ranked provider appears in no score, label, gap or exclusion count", () => {
  for (const n of v3.summary.notRanked) {
    assert.equal(v3.providers.find((p) => p.id === n.provider)?.status, "not-ranked");
    assert.ok(n.finishedEligible < n.of, `${n.provider} finished the whole core yet is not ranked`);
    const s = v3.summary;
    assert.ok(!s.headline.some((h) => h.provider === n.provider));
    assert.ok(!s.gaps.some((g) => g.provider === n.provider || g.leader === n.provider));
    assert.ok(!s.labels.some((l) => l.providers.some((p) => p.provider === n.provider) || l.gaps.some((g) => g.provider === n.provider)));
    assert.ok(!(n.provider in s.exclusions.staleContent.byProvider));
    assert.ok(![...s.providers.complete, ...s.providers.incomplete.map((p) => p.provider)].includes(n.provider));
  }
});

/** v3.json with one fairness entry's raw status replaced. */
const withStatus = (data: V3, provider: string, lane: "default" | "recommended", reason: string): V3 => {
  const copy: V3 = structuredClone(data);
  const entry = copy.summary.fairness.entries.find((e) => e.provider === provider && e.lane === lane);
  assert.ok(entry, `${provider} has a ${lane} entry`);
  entry.status = { kind: "incomplete", reason };
  return copy;
};

test("the board draws each provider at its best complete lane", () => {
  const rows = boardRows(v3);
  const string = rows.find((r) => r.id === "string");
  assert.equal(string?.best, string?.rec, "String's bar is its recommended lane");
  const cut = boardRows(withStatus(v3, "string", "recommended", "raw call made on 40 of 59 raw-applicable eligible tasks")).find((r) => r.id === "string");
  assert.equal(cut?.best, cut?.def, "an incomplete recommended lane never carries the bar");
  assert.equal(cut?.config, "default settings");
});

test("a billing-stopped provider gets no bar and sorts last, from a synthetic stop", async () => {
  const { summarizeV3, v3RowsSchema } = await import(new URL("measure/v3.ts", root).href);
  const { summarizeFairness } = await import(new URL("measure/v3-fair.ts", root).href);
  const rows = v3RowsSchema.parse(JSON.parse(text(`${V3_RESULTS_DIR}/v3-rows.json`)));
  const finished = rows.tasks.filter((t: { window: { kind: string } }) => t.window.kind === "eligible").slice(0, 10).map((t: { taskId: string }) => t.taskId);
  const stop = { provider: "tinyfish", kind: "billing-stop", status: 402, firstRefusalAt: "2026-11-25T09:00:00.000Z", refusedCalls: 3, finishedTaskIds: finished };
  const stopped = v3RowsSchema.parse({ ...rows, notRanked: [...(rows.notRanked ?? []), stop] });
  const summary = v3Schema.shape.summary.parse(JSON.parse(JSON.stringify({ ...summarizeV3(stopped), fairness: summarizeFairness(stopped), notRun: v3.summary.notRun })));
  assert.ok(!summary.headline.some((h) => h.provider === "tinyfish"));
  assert.ok(!summary.fairness.lanes.some((l) => [...l.raw, ...l.agent].some((p) => p.provider === "tinyfish")));
  const board = boardRows({ ...v3, summary });
  const last = board.at(-1);
  assert.equal(last?.id, "tinyfish");
  assert.equal(last?.best, null);
  assert.match(last?.def.status.kind === "incomplete" ? last.def.status.reason : "", /ran out of credits/);
});

test("the run's sittings cover every task in the frozen core once", () => {
  assert.equal(v3.run.sessions.reduce((n, x) => n + x.tasks, 0), v3.summary.frozenCore);
});

test("every source's tasks add up to the frozen core", () => {
  const sum = v3.design.sources.reduce((n, s) => n + s.coreTasks, 0);
  assert.equal(sum, v3.design.core.tasks);
  for (const s of v3.design.sources) assert.equal(s.labels.static + s.labels.js + s.labels.protected, s.coreTasks);
});

test("ranked labels' tiers match the report", () => {
  const report = text(`${V3_RESULTS_DIR}/report/REPORT-v3.md`);
  for (const l of v3.summary.labels.filter((x) => x.inference === "intervals")) {
    const section = report.split(`\n### ${l.label}\n`)[1]?.split("\n### ")[0] ?? "";
    for (const p of l.providers) assert.ok(section.includes(`| ${p.provider} | ${labelTier(l, p.provider)} (exploratory) |`), `${l.label}/${p.provider}`);
  }
});
