import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Addon } from "@/lib/campaign-schema";
import { absent, campaignById, campaigns, featured, latest, ordered, pickFeatured, providers, ranked, runsOfTrack, separate, standing, trackIds, withAddon, withUpcoming } from "@/lib/campaigns";
import { llmsText } from "@/lib/llms";
import { trackInfo } from "@/lib/tracks";
import { v3 } from "@/lib/v3";

const site = fileURLToPath(new URL("../", import.meta.url));
const track = (campaign: string, id: string) => {
  const t = campaignById(campaign)?.tracks.find((x) => x.id === id);
  assert.ok(t, `${campaign} has ${id}`);
  return t;
};

test("the committed campaign files are what their reports say", () => {
  const run = spawnSync(process.execPath, ["--import", "./test/aliases.mjs", "scripts/campaigns.mts", "--check"], { cwd: site, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});

test("every row belongs to a provider its campaign names, once per track", () => {
  for (const c of campaigns) {
    const known = new Set(c.providers.map((p) => p.id));
    for (const t of c.tracks) {
      for (const rows of [ranked(t), separate(t)]) assert.equal(new Set(rows.map((r) => r.provider)).size, rows.length, `${c.id}/${t.id}`);
      for (const x of [...t.rows, ...t.unranked, ...t.notRun]) assert.ok(known.has(x.provider), `${c.id}/${t.id}/${x.provider}`);
      for (const r of t.rows) if (r.ci) assert.ok(r.ci[0] <= r.rate + 1e-9 && r.rate <= r.ci[1] + 1e-9, `${c.id}/${t.id}/${r.provider} sits in its interval`);
    }
  }
});

test("a provider the v3 run left out has no v3 row, unless an add-on file brings one", () => {
  for (const { provider } of v3.summary.notRun) {
    for (const t of campaignById("v3")?.tracks ?? []) {
      const at = standing(t, provider);
      assert.ok(at.kind === "not-run" || (at.kind === "ranked" && at.row.laterRun), `${provider} on ${t.id}`);
    }
  }
});

test("tracks rank by score, or by median time with the fastest first", () => {
  for (const c of campaigns)
    for (const t of c.tracks) {
      const values = ranked(t).map((r) => (t.rankBy === "medianMs" ? -(r.medianMs ?? Infinity) : r.rate));
      assert.deepEqual(values, [...values].sort((a, b) => b - a), `${c.id}/${t.id}`);
    }
});

test("equal scores are listed by the lower cost, a missing cost last, then by name, and stay tied", () => {
  const base = track("v2", "scrape");
  const row = ranked(base)[0]!;
  const rows = [["linkup", 0.02], ["firecrawl", null], ["spider", 0.01], ["contextdev", null], ["tinyfish", 0.01]].map(([provider, costUsd]) => ({ ...row, provider, costUsd, rate: 0.9 }) as typeof row);
  const tied = { ...base, rows };
  assert.deepEqual(ranked(tied).map((r) => r.provider), ["spider", "tinyfish", "linkup", "contextdev", "firecrawl"]);
  for (const r of rows) {
    const s = standing(tied, r.provider);
    assert.ok(s.kind === "ranked" && s.place === 1 && s.tied, r.provider);
  }
});

test("an add-on row joins the campaign, carries its date and leaves the not-run list", () => {
  const base = campaignById("v3");
  assert.ok(base);
  const { laterRun: _, ...row } = ranked(track("v3", "scrape"))[0]!;
  const addon: Addon = { format: 1, addsTo: "v3", campaign: "20270101a", date: "2027-01-01", note: "A synthetic add-on.", providers: [{ id: "exa", name: "Exa" }], tracks: [{ id: "scrape", rows: [{ ...row, provider: "exa", rate: 0.5, ci: null, tier: null }], notes: [] }], sources: [] };
  const merged = withAddon(base, addon);
  const scrape = merged.tracks.find((t) => t.id === "scrape");
  assert.ok(scrape);
  const at = standing(scrape, "exa");
  assert.equal(at.kind === "ranked" && at.row.laterRun?.date, "2027-01-01");
  assert.ok(!scrape.notRun.some((n) => n.provider === "exa"));
  assert.equal(merged.to, "2027-01-01");
  assert.throws(() => withAddon(base, { ...addon, tracks: [{ id: "teleport", rows: [], notes: [] }] }));
});

test("providers are listed by name, so the list never reads as a ranking", () => {
  const names = providers.map((p) => p.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, "en")));
  assert.equal(new Set(providers.map((p) => p.slug)).size, providers.length);
});

test("no address is both a track and a campaign, and every sample task names a file in the repository", () => {
  for (const c of campaigns) assert.ok(!trackIds.includes(c.id), c.id);
  for (const id of trackIds) {
    const sample = trackInfo(id).sample;
    if (sample) assert.ok(existsSync(`${site}../${sample.file}`), sample.file);
  }
});

test("the featured campaign is the one site.json names, and a name with no file stops the build", () => {
  assert.equal(pickFeatured(campaigns, featured.id), featured);
  assert.throws(() => pickFeatured(campaigns, "v99"), /v99/);
  assert.equal(ordered[0], featured);
  assert.deepEqual([...ordered.slice(1)], campaigns.filter((c) => c !== featured));
  assert.ok(campaigns.every((c) => c.from <= latest.from));
  for (const id of trackIds) {
    const runs = runsOfTrack(id);
    assert.equal(new Set(runs.map((r) => r.campaign.id)).size, runs.length, `${id} has one chart a campaign`);
    if (featured.tracks.some((t) => t.id === id)) assert.equal(runs[0]?.campaign, featured, id);
  }
});

test("a run under way has no row, leaves the not-run line and names only what the campaign has", () => {
  const all = campaigns.flatMap((c) => (c.upcoming ?? []).map((u) => ({ c, u })));
  for (const { c, u } of all)
    for (const id of u.tracks) {
      const t = track(c.id, id);
      assert.equal(standing(t, u.provider).kind, "not-run", `${c.id}/${id}/${u.provider}`);
      assert.equal(absent(c, t).find((a) => a.provider === u.provider)?.underWay, u.note);
    }
  for (const c of campaigns) for (const t of c.tracks) for (const a of absent(c, t)) assert.equal(a.underWay !== null, (c.upcoming ?? []).some((u) => u.provider === a.provider && u.tracks.includes(t.id)), `${c.id}/${t.id}/${a.provider}`);
  const base = campaignById("v3");
  assert.ok(base);
  const row = ranked(track("v3", "scrape"))[0]!;
  const shut = base.tracks.find((t) => t.closed);
  assert.ok(shut);
  assert.throws(() => withUpcoming(base, [{ provider: row.provider, tracks: ["scrape"], note: "x" }]), /Delete its entry/);
  assert.throws(() => withUpcoming(base, [{ provider: "nobody", tracks: ["scrape"], note: "x" }]));
  assert.throws(() => withUpcoming(base, [{ provider: row.provider, tracks: ["teleport"], note: "x" }]));
  assert.throws(() => withUpcoming(base, [{ provider: row.provider, tracks: [shut.id], note: "x" }]));
});

test("llms.txt calls only the newest campaign the latest, and names each run under way without a score", () => {
  const text = llmsText();
  assert.ok(text.includes(`## Latest results, campaign ${latest.name}`));
  assert.equal(text.includes(`## Featured results, campaign ${featured.name}`), featured !== latest);
  for (const c of campaigns) assert.equal(text.includes(`Run under way in campaign ${c.name}`), Boolean(c.upcoming?.length), c.id);
});
