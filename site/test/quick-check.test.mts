import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readAddons } from "@/lib/addons";
import { QUICK_KIND, QUICK_MARKER, refuseQuickFolder, refuseQuickJson } from "@/lib/quick-guard";

// A quick check (`npm run quick` in the repository root) is a diagnostic: one provider call per task, checked by
// script. It is never a campaign result. These tests drop its output where site data is read and expect the build to
// stop. The folder below has the files a real one has; every value in it is made up.

const site = fileURLToPath(new URL("../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "wdb-quick-site-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const NOTICE = "Diagnostic only. It is not a campaign result.";
const summary = { kind: QUICK_KIND, notice: NOTICE, provider: "example", lane: "default", void: false, usd: 77.77, sets: [{ id: "v2-map", status: "ran", all: { pass: 99, total: 99 } }], misses: [] };
const row = { kind: QUICK_KIND, set: "v2-map", taskId: "map-made-up", family: "docs-url-set", provider: "example", lane: "default", verdict: "pass", reason: null, keySource: "frozen", keyMoved: false, startedAt: "2099-01-01T00:00:00.000Z", call: null };

/** A quick-check folder as the tool writes it. */
function quickFolder(dir: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, QUICK_MARKER), JSON.stringify({ kind: QUICK_KIND, notice: NOTICE }));
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary));
  writeFileSync(join(dir, "rows.jsonl"), `${JSON.stringify(row)}\n`);
  return dir;
}

test("a quick-check folder among the add-ons stops the data build, wherever it sits", () => {
  const top = join(scratch, "addons-top");
  quickFolder(join(top, "example-quick"));
  assert.throws(() => readAddons(top), /site\/src\/data\/addons\/example-quick is a quick check .* never published/);

  // Inside a run folder of a separate run, where a track file would go.
  const nested = join(scratch, "addons-nested");
  quickFolder(join(nested, "example", "20990101a"));
  assert.throws(() => readAddons(nested), /addons\/example\/20990101a is a quick check/);

  // One file copied out of its folder and renamed after a track still says what it is.
  const loose = join(scratch, "addons-loose");
  mkdirSync(join(loose, "example"), { recursive: true });
  writeFileSync(join(loose, "example", "speed.json"), JSON.stringify(summary));
  assert.throws(() => readAddons(loose), /addons\/example\/speed\.json is a quick check/);
  mkdirSync(join(loose, "rows"), { recursive: true });
  writeFileSync(join(loose, "rows", "rows.jsonl"), `${JSON.stringify(row)}\n`);
  assert.throws(() => refuseQuickFolder(join(loose, "rows"), "rows"), /rows\/rows\.jsonl is a quick check/);
});

test("the guard leaves real data alone", () => {
  assert.doesNotThrow(() => refuseQuickFolder(join(site, "src/data/addons"), "site/src/data/addons"));
  assert.doesNotThrow(() => refuseQuickFolder(join(site, "test/fixtures/addons"), "fixtures"));
  assert.doesNotThrow(() => refuseQuickJson({ kind: "campaign" }, "x"));
  assert.doesNotThrow(() => refuseQuickJson(null, "x"));
  assert.ok(readAddons(join(site, "test/fixtures/addons")).length > 0);
});

test("the site build rejects a quick-check file among the campaign files", () => {
  // The pages read src/data/campaigns/*.json when they are built. This loads the same module on a copy of the data.
  const root = join(scratch, "site");
  const campaigns = join(root, "src/data/campaigns");
  mkdirSync(campaigns, { recursive: true });
  cpSync(join(site, "src/data/site.json"), join(root, "src/data/site.json"));
  for (const f of readdirSync(join(site, "src/data/campaigns"))) if (f.endsWith(".json")) cpSync(join(site, "src/data/campaigns", f), join(campaigns, f));
  const build = () => spawnSync(process.execPath, ["--import", join(site, "test/aliases.mjs"), join(site, "test/fixtures/print-site.mts")], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(build().status, 0, "the copy builds before anything is dropped in");

  writeFileSync(join(campaigns, "quick-example.json"), JSON.stringify(summary));
  const withSummary = build();
  assert.notEqual(withSummary.status, 0);
  assert.match(withSummary.stderr, /src\/data\/campaigns\/quick-example\.json is a quick check \(npm run quick\)\. A quick check is a diagnostic, not a campaign result/);

  rmSync(join(campaigns, "quick-example.json"));
  writeFileSync(join(campaigns, QUICK_MARKER), JSON.stringify({ kind: QUICK_KIND, notice: NOTICE }));
  const withMarker = build();
  assert.notEqual(withMarker.status, 0);
  assert.match(withMarker.stderr, /is a quick check/);
});
