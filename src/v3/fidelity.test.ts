import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareControls, fidelityGate, UPSTREAM_MODEL_BACKEND } from "./fidelity.ts";
import { fidelityFile, fidelityFor } from "./phases.ts";
import { egressFromEnv } from "./proxy.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const task = (taskId: string, noTool: boolean, correctPage: boolean | null) => ({ taskId, noTool: { kind: "valid" as const, success: noTool }, correctPage: correctPage === null ? { kind: "invalid" as const, reason: "page-lag" } : { kind: "valid" as const, success: correctPage } });
const ids = Array.from({ length: 40 }, (_, i) => `s${i % 10}/t${i}`);
const site = (id: string) => id.split("/")[0] ?? id;

test("matching control rounds pass the fidelity comparison; a shifted round fails it", () => {
  const posted = ids.map((id, i) => task(id, false, i !== 3));
  const same = compareControls({ ours: posted, posted, site });
  assert.ok(same.every((c) => c.withinInterval), "identical rounds: every interval is [0, 0]");
  assert.deepEqual(same.map((c) => [c.control, c.ours.successes, c.posted.successes, c.pairedTasks]), [["no-tool", 0, 0, 40], ["correct-page", 39, 39, 40]]);
  // One task differs either way, and one window was excluded on our side: still within the interval.
  const close = compareControls({ ours: ids.map((id, i) => task(id, false, i === 7 ? null : i !== 5)), posted, site });
  assert.ok(close.every((c) => c.withinInterval));
  assert.equal(close.find((c) => c.control === "correct-page")?.pairedTasks, 39, "only tasks both rounds graded are paired");
  // A model that answers from memory on many tasks, or misreads the given page, is outside the interval.
  const drift = compareControls({ ours: ids.map((id, i) => task(id, i % 2 === 0, i % 3 !== 0)), posted, site });
  assert.deepEqual(drift.map((c) => c.withinInterval), [false, false]);
});

test("the posted campaign compared with itself passes the gate", async () => {
  const f = await fidelityGate({ repo: REPO, campaign: "20261125c", against: "20261125c", modelBackend: "test" });
  assert.equal(f.pass, true);
  assert.deepEqual(f.controls.map((c) => [c.control, c.ours.successes, c.ours.valid]), [["no-tool", 0, 59], ["correct-page", 58, 59]]);
});

test("a core run through another backend needs a passing fidelity record for that same backend", async () => {
  const dir = await mkdtemp(join(tmpdir(), "web-bench-v3-fidelity-"));
  try {
    assert.equal(await fidelityFor({}, dir), null, "no backend recorded and no file: the posted protocol");
    assert.equal(await fidelityFor({ modelBackend: UPSTREAM_MODEL_BACKEND }, dir), null);
    await assert.rejects(fidelityFor({ modelBackend: "claude-cli" }, dir), /run the fidelity command/);
    await writeFile(fidelityFile(dir), JSON.stringify({ pass: false, modelBackend: "claude-cli" }));
    await assert.rejects(fidelityFor({ modelBackend: "claude-cli" }, dir), /fidelity gate failed/);
    await writeFile(fidelityFile(dir), JSON.stringify({ pass: true, modelBackend: "bedrock" }));
    await assert.rejects(fidelityFor({ modelBackend: "claude-cli" }, dir), /measured through bedrock/);
    await writeFile(fidelityFile(dir), JSON.stringify({ pass: true, modelBackend: "claude-cli", controls: [] }));
    assert.deepEqual(await fidelityFor({ modelBackend: "claude-cli" }, dir), { pass: true, modelBackend: "claude-cli", controls: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("harness egress comes from the standard proxy variables, and fetch may never bypass a proxy the browser uses", () => {
  assert.deepEqual(egressFromEnv({}), { kind: "direct" });
  assert.throws(() => egressFromEnv({ WDB_REQUIRE_PROXY: "1" }), /neither HTTPS_PROXY nor HTTP_PROXY/);
  assert.throws(() => egressFromEnv({ HTTPS_PROXY: "http://u:p@proxy.test:8080" }), /NODE_USE_ENV_PROXY/);
  assert.deepEqual(egressFromEnv({ HTTPS_PROXY: "http://user-1:country%3Dus@proxy.test:8080", NODE_USE_ENV_PROXY: "1", NO_PROXY: "127.0.0.1, api.provider.test" }), {
    kind: "proxy",
    browser: { server: "http://proxy.test:8080", username: "user-1", password: "country=us", bypass: "127.0.0.1,api.provider.test" },
  });
  assert.deepEqual(egressFromEnv({ HTTP_PROXY: "http://proxy.test:3128", NODE_USE_ENV_PROXY: "1" }), { kind: "proxy", browser: { server: "http://proxy.test:3128" } });
  assert.throws(() => egressFromEnv({ HTTPS_PROXY: "socks5://proxy.test:1080", NODE_USE_ENV_PROXY: "1" }), /unsupported proxy scheme/);
});

test("every run manifest names its model backend, a core run keeps its fidelity record, and a resume must use the same backend", async () => {
  const { runPhase } = await import("./campaign.ts");
  const { parseV3RunId } = await import("./profile.ts");
  const { readFile } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "web-bench-v3-manifest-"));
  const env = { model: {}, pages: { render: async () => ({ kind: "unavailable" as const, why: "test" }), plainGet: async () => ({ kind: "unavailable" as const, why: "test" }) }, clock: { now: () => 0, sleep: async () => undefined }, seed: "s", oracle: () => ({}) as never };
  const base = { root, campaign: "c", phase: "core", freezeManifestSha256: "f", implementationSha256: "i", client: "test", units: [], env, budget: null };
  try {
    const runId = parseV3RunId("wb-v3-c-core");
    const fidelity = { pass: true, modelBackend: "claude-cli" };
    await runPhase({ ...base, runId, modelBackend: "claude-cli", fidelity });
    const m = JSON.parse(await readFile(join(root, runId, "manifest.json"), "utf8"));
    assert.equal(m.modelBackend, "claude-cli");
    assert.deepEqual(m.fidelity, fidelity);
    await runPhase({ ...base, runId, modelBackend: "claude-cli", fidelity: { ...fidelity, note: "recomputed" } });
    await assert.rejects(runPhase({ ...base, runId, modelBackend: "bedrock" }), /started with other units/);
    // A run with no recorded backend writes the manifest it always wrote.
    const old = parseV3RunId("wb-v3-c-pilot");
    await runPhase({ ...base, runId: old });
    const o = JSON.parse(await readFile(join(root, old, "manifest.json"), "utf8"));
    assert.equal("modelBackend" in o || "fidelity" in o, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
