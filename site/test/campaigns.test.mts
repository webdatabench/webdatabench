import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Addon } from "@/lib/campaign-schema";
import { campaignById, campaigns, providers, ranked, separate, standing, trackIds, withAddon } from "@/lib/campaigns";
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
