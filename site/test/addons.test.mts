import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readAddons, v3AddonRun } from "@/lib/addons";
import { campaignSchema, type Addon, type Campaign } from "@/lib/campaign-schema";
import { history, withAddon } from "@/lib/campaigns";
import { results } from "@/lib/results";
import { addonRunSchema, v3, type V3AddonRun } from "@/lib/v3";

// The add-on path from report file to page text, on made-up runs. Every value in them is fake: 2099 dates, 77.77 dollars,
// page counts of 99. Nothing here reads src/data/addons/, so a real drop does not change what these tests see.

const site = fileURLToPath(new URL("../", import.meta.url));
const FIXTURES = join(site, "test/fixtures/addons");
const scratch = mkdtempSync(join(tmpdir(), "wdb-addons-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

type Printed = {
  campaign: Campaign;
  tracks: { id: string; ranked: string[]; separate: string[]; notes: { earlier: boolean; text: string }[]; absent: string[]; closed: string | null }[];
  llms: string;
  dataset: { "@graph": [{ "@type": string; "@id": string; dateModified: string }, ...{ "@type": string; name: string; description: string; observationDate: string; subjectOf: { "@id": string } }[]] };
  updates: { date: string; title: string; text: string }[];
  faqs: { id: string; q: string; a: string }[];
  footer: string;
  pages: { path: string; date: string }[];
};

/** What the site says with only these add-ons beside the campaigns. */
let runs = 0;
const settings = JSON.parse(readFileSync(join(site, "src/data/site.json"), "utf8")) as { featured: string; upcoming?: object };
function printSite(addons: readonly [string, Addon][], siteJson: object) {
  const root = join(scratch, `site-${runs++}`);
  const campaigns = join(root, "src/data/campaigns");
  mkdirSync(campaigns, { recursive: true });
  writeFileSync(join(root, "src/data/site.json"), JSON.stringify(siteJson));
  for (const f of readdirSync(join(site, "src/data/campaigns"))) if (/^v\d+\.json$/.test(f)) cpSync(join(site, "src/data/campaigns", f), join(campaigns, f));
  for (const [name, addon] of addons) writeFileSync(join(campaigns, `${name}.json`), JSON.stringify(addon));
  return spawnSync(process.execPath, ["--import", join(site, "test/aliases.mjs"), join(site, "test/fixtures/print-site.mts")], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
}
/** These add-ons are made up, so the copy lists no run under way. */
function siteWith(addons: readonly [string, Addon][]): Printed {
  const run = printSite(addons, { ...settings, upcoming: {} });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Printed;
}
const trackOf = (p: Printed, id: string) => {
  const t = p.tracks.find((x) => x.id === id);
  const data = p.campaign.tracks.find((x) => x.id === id);
  assert.ok(t && data, id);
  return { ...t, data };
};

const plain = siteWith([]);
const folders = readAddons(FIXTURES);
const apart = siteWith(folders);

test("no add-on folder means no add-on rows, and the pages say nothing about them", () => {
  assert.deepEqual(readAddons(join(scratch, "no-such-folder")), []);
  assert.ok(plain.tracks.every((t) => t.separate.length === 0 && t.notes.length === 0 && t.closed === null));
  assert.match(plain.footer, /^Every provider runs/);
  assert.ok(!plain.updates.some((u) => /run separately/.test(u.title)));
  assert.doesNotMatch(plain.llms, /not ranked: /);
});

test("a separate run's row sits apart: no rank, no tier, no gap, not counted", () => {
  for (const id of ["speed", "rendering"]) {
    const before = trackOf(plain, id);
    const now = trackOf(apart, id);
    assert.deepEqual(now.ranked, before.ranked, `${id} ranks the same providers`);
    assert.deepEqual([...new Set(now.separate)], ["exa"]);
    assert.ok(!now.absent.includes("exa") && before.absent.includes("exa"), `exa leaves the ${id} not-run list`);
    const row = now.data.rows.find((r) => r.provider === "exa");
    assert.equal(row?.tier, null);
    assert.equal(row?.laterRun, null);
    assert.deepEqual(row?.separateRun, { campaign: "20990101-fixture", date: "2099-01-01", pages: `Fixture ${id} pages.`, checker: "A fixture checker graded it", client: "Fixture calls came from a fixture machine.", changed: "The fixture product changed between the two runs." });
  }
  for (const t of apart.campaign.tracks) for (const g of t.gaps) assert.ok(t.rows.some((r) => r.provider === g.provider && !r.separateRun), `${t.id} gap on ${g.provider}`);
  for (const t of apart.tracks.filter((x) => !["speed", "rendering"].includes(x.id))) assert.ok(t.absent.includes("exa"), `exa is still not run on ${t.id}`);
  assert.ok(apart.campaign.tracks.every((t) => t.rows.every((r) => "separateRun" in r)), "every row in the download has the field");
  assert.equal(apart.campaign.to, plain.campaign.to, "a separate run does not move the campaign's own dates");
});

test("the note under the chart is the file's own words, and the speed note warns about time", () => {
  const [speed, before] = trackOf(apart, "speed").notes;
  assert.deepEqual(before, { earlier: true, text: "Exa's earlier run, on December 31, 2098, returned 11 of 99 pages right, with a median call of 10.0 s. Older fixture speed pages. The fixture product changed between the two runs." });
  assert.equal(speed?.earlier, false);
  assert.equal(
    speed?.text,
    "Web Data Bench ran Exa separately on January 1, 2099. That is not the same measurement as the ranked rows, so it has no rank. Fixture speed pages. A fixture checker graded it. Fixture calls came from a fixture machine. The calls came from a different machine and place, so small differences in time mean nothing. Exa returned 77 of 99 pages right.",
  );
  assert.doesNotMatch(trackOf(apart, "rendering").notes[0]?.text ?? "", /differences in time/);
  assert.equal(trackOf(apart, "rendering").notes.length, 1);
  assert.match(trackOf(apart, "speed").data.scoreNote, /^Every ranked provider returned/);
  assert.ok(trackOf(apart, "speed").data.notes.includes("Exa, run separately on January 1, 2099: 2 of 99 calls failed (fixture-error), counted as misses."));
});

test("a provider the site has never named brings its name in addon.json", () => {
  assert.deepEqual(trackOf(apart, "freshness").separate, ["fixture-co"]);
  assert.ok(apart.pages.some((p) => p.path === "/providers/fixture-co"));
  const dir = join(scratch, "unnamed/run");
  mkdirSync(dir, { recursive: true });
  cpSync(join(FIXTURES, "unnamed/freshness.json"), join(dir, "freshness.json"));
  assert.throws(() => readAddons(join(scratch, "unnamed")), /no display name for provider fixture-co/);
});

test("a provider's separate runs on one track come newest first, and the later one must say what changed", () => {
  const runs = trackOf(apart, "speed").data.rows.filter((r) => r.provider === "exa").map((r) => [r.separateRun?.date, r.rate < 0.5]);
  assert.deepEqual(runs, [["2099-01-01", false], ["2098-12-31", true]]);
  assert.deepEqual(folders.map(([name]) => name), ["addon-separate-first", "addon-separate-second", "addon-unnamed"]);
  const root = join(scratch, "unchanged");
  cpSync(join(FIXTURES, "separate"), join(root, "separate"), { recursive: true });
  const file = join(root, "separate/second/speed.json");
  const speed = JSON.parse(readFileSync(file, "utf8")) as { separateRun: { changed?: string } };
  delete speed.separateRun.changed;
  writeFileSync(file, JSON.stringify(speed));
  assert.throws(() => readAddons(root), /exa on speed: run 20990101-fixture follows an earlier one\. Add "changed"/);
});

test("a file without separateRun, or named after another track, stops the build", () => {
  const speed = JSON.parse(readFileSync(join(FIXTURES, "separate/second/speed.json"), "utf8")) as Record<string, unknown>;
  const put = (root: string, file: string, data: unknown): string => {
    mkdirSync(join(scratch, root, "run"), { recursive: true });
    writeFileSync(join(scratch, root, "run", file), JSON.stringify(data));
    return join(scratch, root);
  };
  assert.throws(() => readAddons(put("unmarked", "speed.json", { ...speed, separateRun: undefined })), /has no separateRun/);
  assert.throws(() => readAddons(put("misnamed", "rendering.json", speed)), /Name it speed\.json/);
});

test("llms.txt, JSON-LD, the changelog and the sitemap tell the two kinds of row apart", () => {
  assert.match(apart.llms, /- Speed \(.*\. Run separately, not ranked, newest first: Exa 7\.8 s \(2099-01-01, 77 of 99 right\), Exa 10\.0 s \(2098-12-31, 11 of 99 right\)\n/);
  assert.match(apart.llms, /Do not rank such a row against the others/);
  const [dataset, ...rows] = apart.dataset["@graph"];
  const observed = rows.find((o) => o.name === "Exa on Speed, v3, run separately on 2099-01-01 and not ranked");
  assert.ok(rows.some((o) => o.name === "Exa on Speed, v3, run separately on 2098-12-31 and not ranked"));
  assert.equal(observed?.observationDate, "2099-01-01");
  assert.match(observed?.description ?? "", /^7\.8 s, 77 of 99 right\. Web Data Bench ran Exa separately/);
  assert.equal(dataset.dateModified, "2099-01-01");
  assert.deepEqual(apart.updates.slice(0, 3).map((u) => `${u.date} ${u.title}`), ["2099-01-01 Fixture Co run separately on 1 track, beside campaign v3", "2099-01-01 Exa run separately again on 2 tracks, beside campaign v3", "2098-12-31 Exa run separately on 1 track, beside campaign v3"]);
  assert.match(apart.updates[1]?.text ?? "", /^Tracks: speed and JavaScript rendering\. .* The fixture product changed between the two runs\.$/);
  assert.match(apart.footer, /^Every ranked provider runs/);
  assert.equal(apart.pages.find((p) => p.path === "/v3")?.date, "2099-01-01");
});

test("the JSON-LD rows point at the dataset, and none sits in hasPart, where Google takes only datasets", () => {
  const [dataset, ...rows] = apart.dataset["@graph"];
  assert.equal(dataset["@type"], "Dataset");
  assert.ok(!("hasPart" in dataset));
  assert.equal(rows.length, apart.tracks.reduce((n, t) => n + t.ranked.length + t.separate.length, 0));
  for (const row of rows) {
    assert.equal(row["@type"], "Observation");
    assert.equal(row.subjectOf["@id"], dataset["@id"]);
  }
});

/** The committed rerun in the shape `--addon` writes, with every score replaced by a fake one. */
const fakeRun = (provider: string, change: Partial<V3AddonRun> = {}): V3AddonRun => {
  assert.ok(v3.rerun);
  const score = (rate: number) => ({ provider, successes: 7, tasks: 59, rate, operatorCi: [0.01, 0.99] as [number, number], platformCi: [0.01, 0.99] as [number, number] });
  return addonRunSchema.parse({
    ...v3.rerun,
    provider,
    campaign: "20990101-fixture",
    runId: "wb-v3-20990101-fixture-core",
    lastWindowAt: "2099-01-02T00:00:00.000Z",
    entry: { ...v3.rerun.entry, provider },
    raw: score(0.11),
    agent: score(0.11),
    modelBackend: "fixture-backend",
    fidelity: { pass: true, modelBackend: "fixture-backend" },
    eligibleTasks: 57,
    lanes: [
      { lane: "default", raw: score(0.11), agent: score(0.11) },
      { lane: "recommended", raw: score(0.22), agent: score(0.22) },
    ],
    recommended: { request: { fixtureSetting: true }, why: "A fixture.", ran: true },
    ...change,
  });
};

test("an add-on run in v3.json ranks as a later run, with its recommended score and what it recorded about itself", () => {
  const addon = v3AddonRun(fakeRun("exa"));
  const later = siteWith([["addon-v3-exa", addon]]);
  const scrape = trackOf(later, "scrape");
  assert.ok(scrape.ranked.includes("exa") && !scrape.separate.length && !scrape.absent.includes("exa"));
  const row = scrape.data.rows.find((r) => r.provider === "exa");
  assert.equal(row?.laterRun?.date, "2099-01-02");
  assert.equal(row?.separateRun, null);
  assert.deepEqual(row?.recommended, { rate: 0.22, ci: [0.01, 0.99], settings: "fixtureSetting" });
  assert.equal(row?.laterRun?.note, "Web Data Bench ran it on the same 59 frozen tasks, with the same grader. It is scored on 57 of them. The other 2 were left out because the key or the page changed, or could not be read, during this run. The posted providers were scored on all 59, with none left out. Counting the 2 as failures, it got 7 of 59 (12%). The agent's model was reached through a different client. The control tasks showed no gap between the two clients that rules out chance.");
  assert.equal(later.campaign.to, "2099-01-02");
  assert.match(later.llms, /Exa 11% \[1% to 99%\] \(later run 2099-01-02\)/);
  assert.throws(() => v3AddonRun(fakeRun("exa", { fidelity: null })), /no passing fidelity gate/);
});

test("tracks whose tasks were never published say so once a campaign has add-on rows", () => {
  for (const id of ["search", "documents", "map", "crawl", "extraction-hard"]) {
    const t = trackOf(apart, id);
    assert.equal(t.closed, "The tasks for this track were not published, so no provider can be added to it.");
    assert.ok(t.absent.includes("spider"));
  }
  assert.equal(trackOf(apart, "scrape").closed, null);
  const both = siteWith([...folders.slice(0, 2).map(([n, a]): [string, Addon] => [n, JSON.parse(JSON.stringify(a).replaceAll('"exa"', '"spider"').replaceAll('"Exa"', '"Spider"')) as Addon]), ["addon-v3-spider", v3AddonRun(fakeRun("spider"))]]);
  const answer = both.faqs.find((f) => f.id === "spider")?.a ?? "";
  assert.match(answer, /On speed and JavaScript rendering, Web Data Bench ran it separately\./);
  assert.match(answer, /It was not run on search, documents, map, crawl and extraction, hard pages\. The tasks for those tracks were not published/);
});

test("an add-on file still passes the campaign schema once merged", () => {
  assert.doesNotThrow(() => campaignSchema.parse(apart.campaign));
});

/* A later run on a v2 track: one track of a MEASURE-v2 summary, holding the posted rows and the added provider's. */

const v2 = campaignSchema.parse(JSON.parse(readFileSync(join(site, "src/data/campaigns/v2.json"), "utf8")));
type Measured = { track: string; coreTasks: number; providers: { provider: string; tier: string; agent: object; retrieval: object; costPerSuccessUsd: number | null; medianMs: number | null }[]; gaps: object[] };
/** The posted v2 search track as a measured build would write it, with a made-up Exa row added. */
function measuredSearch(change: (t: Measured) => void = () => undefined): Measured {
  const posted = results.tracks.find((t) => t.id === "search");
  assert.ok(posted);
  const metric = (successes: number, tasks: number) => ({ successes, tasks, rate: successes / tasks, ci: [0.11, 0.99] });
  const t: Measured = {
    track: "search",
    coreTasks: posted.tasks,
    providers: [
      ...posted.providers.flatMap((p) => (p.agent ? [{ provider: p.id, tier: posted.detected.some((d) => d.provider === p.label) ? "below" : "top", agent: metric(p.agent.successes, p.agent.tasks), retrieval: metric(1, 27), costPerSuccessUsd: 77.77, medianMs: 99 }] : [])),
      { provider: "exa", tier: "below", agent: metric(3, posted.tasks), retrieval: metric(9, 27), costPerSuccessUsd: 77.77, medianMs: 9999 },
    ],
    gaps: [
      { provider: "exa", reference: "linkup", difference: -0.83, ci: [-0.99, -0.55], resolved: true },
      ...posted.providers.filter((p) => p.id !== "linkup").map((p) => ({ provider: p.id, reference: "linkup", difference: -0.1, ci: [-0.2, 0.1], resolved: false })),
    ],
  };
  change(t);
  return t;
}
let folderCount = 0;
function v2Folder(file: Measured, about: object = {}): string {
  const root = join(scratch, `v2-addons-${folderCount++}`);
  mkdirSync(join(root, "later"), { recursive: true });
  writeFileSync(join(root, "later/addon.json"), JSON.stringify({ addsTo: "v2", campaign: "fixture-v2-later", date: "2099-02-03", note: "A fixture note.", providers: [{ id: "exa", name: "Exa" }], tracks: { search: "search.json" }, sources: ["results/fixture"], ...about }));
  writeFileSync(join(root, "later/search.json"), JSON.stringify(file));
  return root;
}

test("a later run on a v2 track comes from a measured build: its row ranks, with its tier, its gap and its date", () => {
  const [[name, addon]] = readAddons(v2Folder(measuredSearch(), { notes: { search: ["A fixture track note."] } })) as [[string, Addon]];
  assert.equal(name, "addon-later");
  assert.deepEqual(addon.tracks.map((t) => [t.id, t.rows.map((r) => r.provider)]), [["search", ["exa"]]], "only the add-on's own provider is taken from the file");
  assert.deepEqual(addon.sources, ["site/src/data/addons/later", "results/fixture"]);
  const merged = withAddon(v2, addon);
  const search = merged.tracks.find((t) => t.id === "search");
  const before = v2.tracks.find((t) => t.id === "search");
  assert.ok(search && before);
  const row = search.rows.find((r) => r.provider === "exa");
  assert.deepEqual(row, { provider: "exa", rate: 0.1, successes: 3, tasks: 30, ci: [0.11, 0.99], tier: "below", costUsd: 77.77, medianMs: 9999, p95Ms: null, responseRate: 9 / 27, settings: "default settings", recommended: null, breakdown: [], laterRun: { campaign: "fixture-v2-later", date: "2099-02-03", note: "A fixture note." }, separateRun: null });
  assert.deepEqual(search.rows.filter((r) => r.provider !== "exa"), before.rows.filter((r) => r.provider !== "exa"), "every posted row is untouched");
  assert.deepEqual(search.gaps, [...before.gaps, { provider: "exa", reference: "linkup", difference: -0.83, ci: [-0.99, -0.55] }]);
  assert.equal(merged.to, "2099-02-03");
  assert.deepEqual(search.notes, [...before.notes, "A fixture track note."]);
  assert.throws(() => readAddons(v2Folder(measuredSearch(), { notes: { map: ["x"] } })), /notes for map, a track it does not add/);
  assert.ok(merged.providers.some((p) => p.id === "exa" && p.name === "Exa"));
  assert.doesNotThrow(() => campaignSchema.parse(merged));
});

test("a v2 later run is refused unless the build left every posted row as it was", () => {
  const refused = (change: (t: Measured) => void, why: RegExp, about: object = {}) => assert.throws(() => readAddons(v2Folder(measuredSearch(change), about)), why);
  refused((t) => { t.track = "map"; }, /holds the map track, not search/);
  refused((t) => { t.coreTasks = 29; }, /not the same frozen set/);
  refused((t) => { (t.providers[0] as { agent: { successes: number } }).agent.successes -= 1; }, /score differs from the posted one/);
  refused((t) => { const p = t.providers.find((x) => x.provider === "firecrawl"); if (p) p.tier = "below"; }, /moves firecrawl to the below tier/);
  refused((t) => { t.gaps = [{ provider: "linkup", reference: "exa", difference: -0.1, ci: [-0.2, 0.1], resolved: false }, ...t.gaps.filter((g) => (g as { provider: string }).provider !== "exa")]; }, /exa now leads search/);
  refused((t) => { t.providers = t.providers.filter((p) => p.provider !== "exa"); }, /no search score for exa/);
});

test("a rerun that takes the lead moves the whole track's tiers and gaps with it, and no posted score", () => {
  const id = "firecrawl-20990203";
  const lead = (t: Measured): void => {
    const row = t.providers.find((p) => p.provider === "exa");
    if (row) Object.assign(row, { provider: id, tier: "top" });
    for (const p of t.providers) if (p.provider === "you") p.tier = "below"; else if (p.provider !== id) p.tier = "top";
    t.gaps = t.providers.filter((p) => p.provider !== id).map((p) => ({ provider: p.provider, reference: id, difference: -0.3, ci: p.provider === "you" ? [-0.5, -0.1] : [-0.5, 0.1], resolved: p.provider === "you" }));
  };
  const about = { providers: [{ id: "firecrawl", name: "Firecrawl" }], rowIds: { firecrawl: id } };
  const [[, addon]] = readAddons(v2Folder(measuredSearch(lead), about)) as [[string, Addon]];
  const before = v2.tracks.find((t) => t.id === "search");
  const after = withAddon(v2, addon).tracks.find((t) => t.id === "search");
  assert.ok(before && after);
  assert.deepEqual(after.gaps, [{ provider: "you", reference: "firecrawl", difference: -0.3, ci: [-0.5, -0.1] }], "every gap is against the new leader");
  assert.deepEqual(after.rows.filter((r) => r.tier === "below").map((r) => r.provider), ["you"]);
  const scores = (rows: typeof after.rows) => rows.filter((r) => r.provider !== "firecrawl").map(({ tier: _, ...r }) => r);
  assert.deepEqual(scores(after.rows), scores(before.rows), "only tiers move");
  // The next rerun's build decides again, so a lost lead gives the posted tiers and gaps back.
  const lost = (t: Measured): void => { for (const x of [...t.providers, ...t.gaps] as { provider: string }[]) if (x.provider === "exa") x.provider = id; };
  const [[, next]] = readAddons(v2Folder(measuredSearch(lost), { ...about, campaign: "fixture-v2-next", date: "2099-03-04" })) as [[string, Addon]];
  const back = withAddon(withAddon(v2, addon), next).tracks.find((t) => t.id === "search");
  assert.deepEqual(new Map(back?.rows.filter((r) => r.provider !== "firecrawl").map((r) => [r.provider, r.tier])), new Map(before.rows.filter((r) => r.provider !== "firecrawl").map((r) => [r.provider, r.tier])));
  assert.deepEqual(back?.gaps.map((g) => g.reference), ["linkup"], "measured against the posted leader again");
});

test("the build stops when the featured campaign has no file, and when a run under way already has its row", () => {
  const missing = printSite([], { ...settings, featured: "v99", upcoming: {} });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /features campaign v99/);
  const landed = printSite([["addon-v3-exa", v3AddonRun(fakeRun("exa"))]], { ...settings, upcoming: { v3: [{ provider: "exa", tracks: ["scrape"], note: "A made-up run." }] } });
  assert.notEqual(landed.status, 0);
  assert.match(landed.stderr, /exa has a row on v3 scrape\. Delete its entry/);
  const waiting = printSite([], { ...settings, upcoming: { v3: [{ provider: "exa", tracks: ["scrape"], note: "A made-up run." }] } });
  assert.equal(waiting.status, 0, waiting.stderr);
  const printed = JSON.parse(waiting.stdout) as Printed;
  assert.deepEqual((printed.campaign as { upcoming?: unknown }).upcoming, [{ provider: "exa", tracks: ["scrape"], note: "A made-up run." }]);
  assert.match(printed.llms, /Run under way in campaign v3, on the same tasks, with no score yet: Exa on scrape\./);
});

/* A later run of a provider that already has a posted row on the track. */

test("a later run of a provider with a posted row ranks as its row, and the posted row stays under it as the earlier run", () => {
  const posted = results.tracks.find((t) => t.id === "search");
  const before = v2.tracks.find((t) => t.id === "search");
  assert.ok(posted && before);
  const was = before.rows.find((r) => r.provider === "firecrawl");
  assert.ok(was);
  // The build keeps Firecrawl's posted row under its own id and puts the later run beside it under another.
  const file = measuredSearch((t) => {
    const row = t.providers.find((p) => p.provider === "exa");
    if (row) row.provider = "firecrawl-20990203";
    t.gaps = t.gaps.map((g) => ((g as { provider: string }).provider === "exa" ? { ...g, provider: "firecrawl-20990203" } : g));
  });
  const about = { providers: [{ id: "firecrawl", name: "Firecrawl" }], rowIds: { firecrawl: "firecrawl-20990203" } };
  const [[, addon]] = readAddons(v2Folder(file, about)) as [[string, Addon]];
  assert.deepEqual(addon.tracks[0]?.rows.map((r) => [r.provider, r.successes]), [["firecrawl", 3]], "the later row is filed under the provider's own id");
  assert.deepEqual(addon.tracks[0]?.gaps, [{ provider: "firecrawl", reference: "linkup", difference: -0.83, ci: [-0.99, -0.55] }]);
  const merged = withAddon(v2, addon);
  const search = merged.tracks.find((t) => t.id === "search");
  assert.ok(search);
  const rows = search.rows.filter((r) => r.provider === "firecrawl");
  assert.equal(rows.length, 1, "one ranked row a provider");
  const [now] = rows;
  assert.equal(now?.successes, 3);
  assert.equal(now?.laterRun?.date, "2099-02-03");
  assert.deepEqual(now?.earlier, [{ ...was, date: before.date, campaign: before.campaign }], "the posted row is kept whole, with its own date");
  assert.deepEqual(search.rows.filter((r) => r.provider !== "firecrawl"), before.rows.filter((r) => r.provider !== "firecrawl"));
  assert.doesNotThrow(() => campaignSchema.parse(merged));
  assert.deepEqual(history(search).filter((h) => h.row.provider === "firecrawl").map((h) => [h.row.provider, h.date, h.run, h.row.successes, h.shown]), [["firecrawl", "2099-02-03", addon.campaign, 3, true], ["firecrawl", before.date, before.campaign, was.successes, false]], "the run list keeps both runs and marks the one the chart shows");
  // A second later run keeps both earlier ones, newest first.
  const again = withAddon(merged, { ...addon, campaign: "fixture-v2-third", date: "2099-03-04" });
  assert.deepEqual(again.tracks.find((t) => t.id === "search")?.rows.find((r) => r.provider === "firecrawl")?.earlier?.map((e) => e.date), ["2099-02-03", before.date]);
  // The posted row in the file must still be the posted row.
  assert.throws(() => readAddons(v2Folder(measuredSearch((t) => { const p = t.providers.find((x) => x.provider === "firecrawl"); if (p) (p.agent as { successes: number }).successes -= 1; const row = t.providers.find((x) => x.provider === "exa"); if (row) row.provider = "firecrawl-20990203"; }), about)), /firecrawl's search score differs from the posted one/);
});
