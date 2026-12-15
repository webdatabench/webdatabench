// The Spider add-on (worksheet v3.3): Spider runs only in a campaign frozen with the v3.3 inputs, on exactly its
// settings-matrix row plus its documented recommended lane, and every campaign frozen before keeps its roster.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallContext } from "../core/types.ts";
import { spider } from "../adapters/spider.ts";
import { parseNotRun, parseWorksheet, phaseNeed, planProviders } from "./budget.ts";
import { FREEZE_INPUTS, FREEZE_INPUTS_V33, freeze, loadFrozen, worksheetOf, WORKSHEET_V32, WORKSHEET_V33 } from "./freeze.ts";
import { loadRecommended, RECOMMENDED_FILES, RECOMMENDED_FILES_V33, sameAsDefault } from "./lanes.ts";
import { loadSettingsMatrix, MATRIX_V32, rowOf, settingsFromRow } from "./matrix.ts";
import { campaignProviders } from "./phases.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const read = (p: string) => readFile(join(REPO, p), "utf8");
const v32 = await loadSettingsMatrix(new URL(`../../${MATRIX_V32}`, import.meta.url));

/** Captures the JSON body of every request the adapter sends, and answers with one Spider page. */
async function bodies(run: () => Promise<unknown>): Promise<Record<string, unknown>[]> {
  const saved = { fetch: globalThis.fetch, key: process.env.SPIDER_API_KEY };
  const seen: Record<string, unknown>[] = [];
  process.env.SPIDER_API_KEY = "test-only-placeholder";
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    seen.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Response.json([{ url: "https://shop.test/p", content: "# Page", status: 200, error: null, costs: { total_cost: 0.0003 } }]);
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.key === undefined) delete process.env.SPIDER_API_KEY;
    else process.env.SPIDER_API_KEY = saved.key;
  }
  return seen;
}

test("Spider's v3 request is its default lane plus the matrix row, and the recommended lane adds readability and nothing else", async () => {
  const row = rowOf(v32, "spider");
  const recommended = (await loadRecommended(REPO, v32, Object.fromEntries(RECOMMENDED_FILES_V33.map((f) => [f, ""])))).spider;
  assert.ok(recommended);
  assert.deepEqual(recommended.request, { readability: true });
  assert.equal(sameAsDefault(recommended), false, "the recommended lane runs");
  const base: CallContext = { lane: "default", timeoutMs: 1000, signal: AbortSignal.timeout(10_000), scrapeSettings: settingsFromRow(row) };
  const [defaultBody, recBody] = await bodies(async () => {
    await spider.scrape?.({ url: "https://shop.test/p" }, base);
    await spider.scrape?.({ url: "https://shop.test/p" }, { ...base, scrapeSettings: { ...settingsFromRow(row), extra: recommended.request } });
  });
  assert.deepEqual(defaultBody, { url: "https://shop.test/p", return_format: "markdown", cache: false, country_code: "us", limit: 1 });
  assert.deepEqual(recBody, { ...defaultBody, readability: true });
});

test("only the v3.3 worksheet runs Spider; the v3.2 worksheet and every campaign frozen with it still leave it out", async () => {
  const w33 = await read(WORKSHEET_V33);
  assert.deepEqual(Object.keys(parseWorksheet(w33)), ["spider"]);
  assert.deepEqual(parseNotRun(w33), []);
  const w32 = await read(WORKSHEET_V32);
  assert.equal(parseWorksheet(w32).spider, undefined);
  assert.equal(parseNotRun(w32)[0]?.provider, "spider");
  for (const campaign of ["20261125", "20261125c"]) assert.ok(!(await campaignProviders(REPO, campaign)).includes("spider"), campaign);
  // A default freeze pins the same inputs as before; Spider's files are pinned only by the v3.3 set.
  assert.ok(!FREEZE_INPUTS.some((f) => f.endsWith("/spider.json") || f === WORKSHEET_V33));
  assert.deepEqual(RECOMMENDED_FILES.map((f) => f.split("/").pop()), ["firecrawl.json", "contextdev.json", "linkup.json", "tinyfish.json", "browserbase.json", "string.json"]);
  assert.ok(FREEZE_INPUTS_V33.includes("providers/v3-recommended/spider.json"));
  assert.equal(worksheetOf({ inputs: Object.fromEntries(FREEZE_INPUTS_V33.map((f) => [f, ""])) }), WORKSHEET_V33);
});

test("the v3.3 wallet cap funds the 59-task core on both lanes at the worst case, and the pilot with its reserve", async () => {
  const worksheet = parseWorksheet(await read(WORKSHEET_V33));
  const recommended = await loadRecommended(REPO, v32, Object.fromEntries(RECOMMENDED_FILES_V33.map((f) => [f, ""])));
  const root = await mkdtemp(join(tmpdir(), "web-bench-v3-spider-"));
  try {
    const core = await planProviders({ root, runId: "wb-v3-x-core", phase: { kind: "core", tasks: 59 }, worksheet, matrix: v32, only: ["spider"], recommended });
    assert.equal(core[0]?.kind, "run");
    assert.equal(core[0]?.kind === "run" && core[0].lanes.length, 2);
    assert.ok(Math.abs(core[0]?.needUsd - 2 * phaseNeed({ kind: "core", tasks: 59 }, 0.02).needUsd) < 1e-9);
    assert.ok(Math.abs((core[0]?.needUsd ?? 0) - 4.72) < 1e-9);
    const pilot = await planProviders({ root, runId: "wb-v3-x-pilot", phase: { kind: "pilot", tasks: 20 }, worksheet, matrix: v32, only: ["spider"], recommended });
    assert.equal(pilot[0]?.kind, "run", "the pilot, its repair allowance and a 40-task core fit under the cap");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a v3.3 derived freeze pins the v3.3 inputs and reruns the source's allowed core", async () => {
  const repo = await mkdtemp(join(tmpdir(), "web-bench-v3-spider-freeze-"));
  try {
    for (const p of ["src", "measure", "package.json", "package-lock.json"]) await symlink(join(REPO, p), join(repo, p));
    for (const p of new Set([...FREEZE_INPUTS, ...FREEZE_INPUTS_V33, "results/campaign-v3/redacted-inputs.json"])) {
      await mkdir(join(repo, p, ".."), { recursive: true });
      try {
        await writeFile(join(repo, p), await readFile(join(REPO, p)));
      } catch (e) {
        if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e;
      }
    }
    const src = await freeze({ repo, campaign: "src" });
    const coreBody = await readFile(src.paths.core, "utf8");
    const ids = (JSON.parse(coreBody) as { task: { id: string } }[]).map((t) => t.task.id);
    const { createHash } = await import("node:crypto");
    await writeFile(join(src.paths.dir, "controls-verdict.json"), JSON.stringify({ final: { kind: "providers-may-run", round: 0, core: ids }, coreFile: "core-tasks.json", coreSha256: createHash("sha256").update(coreBody).digest("hex") }));
    const addon = await freeze({ repo, campaign: "addon", from: "src", inputs: "v3.3" });
    assert.deepEqual(Object.keys(addon.manifest.inputs).sort(), [...FREEZE_INPUTS_V33].sort());
    const loaded = await loadFrozen({ repo, campaign: "addon", implementation: "must-match" });
    assert.deepEqual(loaded.core.map((t) => t.task.id), ids);
    assert.deepEqual(await campaignProviders(repo, "addon"), ["spider"]);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
