import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseFields, drawCore, drawPilot, drawReplacements, FREEZE_INPUTS, freeze, instructionFor, loadFrozen, parseCandidates, DRAW_SEED, REDACTED_INPUTS, type AdmittedRow } from "./freeze.ts";
import { gateField } from "./grading.ts";
import { MATRIX_V32 } from "./matrix.ts";
import { POOL_SOURCES } from "./pool.ts";
import { parseV3Task } from "./task.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const rows = parseCandidates(await readFile(join(REPO, "results/campaign-v3/candidates.jsonl"), "utf8"));
const all = new Set(POOL_SOURCES);

test("the core draw is 60 tasks by pool.ts's allocation, stratified by label, from the core group only", () => {
  const a = drawCore({ seed: DRAW_SEED, rows, includedSources: all });
  const b = drawCore({ seed: DRAW_SEED, rows, includedSources: all });
  assert.deepEqual(a.tasks.map((t) => t.task.id), b.tasks.map((t) => t.task.id));
  assert.equal(a.tasks.length, 60);
  for (const [source, byLabel] of Object.entries(a.allocation))
    for (const [label, n] of Object.entries(byLabel)) assert.equal(a.tasks.filter((t) => t.source === source && t.label === label).length, n, `${source}/${label}`);
  assert.ok(a.tasks.every((t) => t.group === "core"));
  for (const source of ["shopify", "mastodon"]) {
    const ops = a.tasks.filter((t) => t.source === source).map((t) => t.operator);
    assert.equal(new Set(ops).size, ops.length, `one task per ${source} operator`);
  }
  for (const t of a.tasks) {
    parseV3Task(t.task);
    assert.ok(t.screeningKey.every((k) => gateField(t.source, k).pass), `${t.task.id} is gradable`);
  }
});

test("an entity with an ungradable field and no replacement field is replaced by the next entity in its stratum", () => {
  const { tasks, skipped } = drawCore({ seed: DRAW_SEED, rows, includedSources: all });
  assert.deepEqual(skipped.map((s) => [s.entity, s.stratum]), [["mastodon:syzito.xyz/117585748858468265", "mastodon/js"]]);
  const replacement = skipped[0]?.replacedBy ?? "";
  assert.ok(tasks.some((t) => `${t.source}:${t.entityId}` === replacement));
  assert.ok(!tasks.some((t) => t.entityId.startsWith("syzito.xyz/")));
});

test("a failing field is replaced by the next visible field when its key was saved, keeping the label", () => {
  const syzito = rows.find((r) => r.id === "syzito.xyz/117585748858468265");
  assert.ok(syzito);
  // The saved row has no key for an unchosen field, so the entity is unusable.
  assert.equal(chooseFields(syzito).kind, "unusable");
  const withPost: AdmittedRow = {
    ...syzito,
    outcome: { ...syzito.outcome, keyFields: ["display-name", "username", "post", "posted"], observations: [...syzito.outcome.observations, { field: "post", js: "Hello from the test post body", noJs: null }] },
  };
  const post = { kind: "text", name: "post", value: "Hello from the test post body" } as const;
  const choice = chooseFields(withPost, [...syzito.outcome.result.fields, post]);
  assert.equal(choice.kind, "ok");
  if (choice.kind !== "ok") return;
  assert.deepEqual(choice.fields.map((f) => f.name), ["post", "username", "posted"]);
  assert.deepEqual(choice.replaced, [{ from: "display-name", to: "post" }]);
  // A replacement that is not visible in the JS render is never used.
  const hidden: AdmittedRow = { ...withPost, outcome: { ...withPost.outcome, observations: withPost.outcome.observations.map((o) => (o.field === "post" ? { ...o, js: null } : o)) } };
  assert.equal(chooseFields(hidden, [...syzito.outcome.result.fields, post]).kind, "unusable");
});

test("the pilot set is 2 usable dev entities per source, disjoint from the core", () => {
  const pilot = drawPilot({ seed: DRAW_SEED, rows });
  assert.equal(pilot.tasks.length, 2 * POOL_SOURCES.length);
  for (const s of POOL_SOURCES) assert.equal(pilot.tasks.filter((t) => t.source === s).length, 2, s);
  assert.ok(pilot.tasks.every((t) => t.group === "dev"));
  const core = new Set(drawCore({ seed: DRAW_SEED, rows, includedSources: all }).tasks.map((t) => t.task.id));
  assert.ok(pilot.tasks.every((t) => !core.has(t.task.id)));
});

test("instructions ask for bare values and never contain a key value or a display form", () => {
  const tasks = [...drawCore({ seed: DRAW_SEED, rows, includedSources: all }).tasks, ...drawPilot({ seed: DRAW_SEED, rows }).tasks];
  for (const t of tasks) {
    const text = t.task.instruction.toLowerCase();
    assert.ok(t.task.fields.every((f) => text.includes(`"${f.name}"`)), t.task.id);
    for (const k of t.screeningKey) {
      const shown = k.kind === "text-set" ? k.items : [k.value, ...(k.forms ?? [])];
      for (const v of shown) if (v.length >= 4) assert.ok(!text.includes(v.toLowerCase()), `${t.task.id} instruction contains ${JSON.stringify(v)}`);
    }
    if (t.task.fields.some((f) => f.kind === "date")) assert.match(t.task.instruction, /YYYY-MM-DD/);
  }
  const hn = tasks.find((t) => t.source === "hn");
  assert.match(hn?.task.instruction ?? "", /no scheme, no "www\." and no path/);
});

test("pilot 20261109c: a post's date is asked for as the page shows it, never in UTC", () => {
  // Mastodon and Bluesky show a post's time in the viewer's zone with no offset, so a UTC day can't be read off the
  // page; the pilot's Firecrawl agent answered null for that reason. grading.ts accepts the day in any real zone.
  for (const source of ["mastodon", "bluesky"] as const) {
    const instruction = instructionFor(source, [{ kind: "date", name: "posted", value: "2026-11-08" }]);
    assert.doesNotMatch(instruction, /UTC/, source);
    assert.match(instruction, /"posted" \(a JSON string in the form YYYY-MM-DD\): the date the post was published, as the page shows it/, source);
  }
});

test("replacements for a repair round come from the same stratum by the same seed, never reusing an entity", () => {
  const { tasks } = drawCore({ seed: DRAW_SEED, rows, includedSources: all });
  const dropped = tasks.filter((t) => t.source === "hn").slice(0, 2);
  const used = new Set(tasks.map((t) => `${t.source}:${t.entityId}`));
  const { replacements } = drawReplacements({ seed: DRAW_SEED, rows, includedSources: all, used, dropped });
  assert.equal(replacements.length, 2);
  const ids = replacements.map((r) => r.replacement?.task.id);
  assert.equal(new Set(ids).size, 2);
  for (const r of replacements) {
    assert.ok(r.replacement);
    assert.equal(r.replacement.source, "hn");
    assert.ok(!used.has(`hn:${r.replacement.entityId}`));
  }
});

/** A scratch repo: links to the real source tree and copies of the campaign inputs, so the freeze writes only here. */
async function scratchRepo() {
  const dir = await mkdtemp(join(tmpdir(), "web-bench-v3-freeze-"));
  for (const p of ["src", "measure", "package.json", "package-lock.json"]) await symlink(join(REPO, p), join(dir, p));
  for (const p of FREEZE_INPUTS) {
    await mkdir(join(dir, p, ".."), { recursive: true });
    await writeFile(join(dir, p), await readFile(join(REPO, p)));
  }
  return dir;
}

test("freeze writes task files and a manifest with input and implementation hashes, and refuses to overwrite", async () => {
  const repo = await scratchRepo();
  try {
    const first = await freeze({ repo, campaign: "test-freeze" });
    assert.equal(first.manifest.core.tasks, 60);
    assert.equal(first.manifest.pilot.tasks, 20);
    // The entity the freeze replaced is recorded with the entity and task drawn in its place.
    assert.deepEqual(first.manifest.core.replacements, [{ set: "core", stratum: "mastodon/js", dropped: "mastodon:syzito.xyz/117585748858468265", reason: "field display-name fails the gradability gate and no visible, gradable replacement with a saved key is left", replacement: { entity: "mastodon:mastodon.la/117586844244409252", taskId: "mastodon/mastodon.la/117586844244409252" } }]);
    assert.deepEqual(first.manifest.pilot.replacements, []);
    assert.deepEqual([first.manifest.core.replacedFields, first.manifest.pilot.replacedFields], [[], []]);
    assert.equal(Object.keys(first.manifest.inputs).length, FREEZE_INPUTS.length);
    assert.ok(Object.keys(first.manifest.implementation.files).includes("measure/parser.ts"));
    assert.ok(Object.keys(first.manifest.implementation.files).includes("src/v3/freeze.ts"));
    assert.ok(!Object.keys(first.manifest.implementation.files).some((f) => f.endsWith(".test.ts")));
    await assert.rejects(freeze({ repo, campaign: "test-freeze" }), /refusing to overwrite/);
    const loaded = await loadFrozen({ repo, campaign: "test-freeze", implementation: "must-match" });
    assert.equal(loaded.core.length, 60);
    assert.equal(loaded.manifest.core.replacements[0]?.replacement?.taskId, "mastodon/mastodon.la/117586844244409252");
    assert.equal(loaded.manifestSha256, first.manifestSha256);
    // Any change to a frozen input is caught on load.
    await writeFile(join(repo, MATRIX_V32), `${await readFile(join(repo, MATRIX_V32), "utf8")} `);
    await assert.rejects(loadFrozen({ repo, campaign: "test-freeze", implementation: "may-differ" }), /frozen input changed/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a derived freeze reruns the source's provider-eligible core and pilot under the current inputs, and draws nothing", async () => {
  const repo = await scratchRepo();
  try {
    const source = await freeze({ repo, campaign: "src-camp" });
    const dir = source.paths.dir;
    const coreBody = await readFile(source.paths.core, "utf8");
    const all = JSON.parse(coreBody) as { task: { id: string } }[];
    const allowed = all.filter((_, i) => i % 3 !== 1).map((t) => t.task.id);
    const verdict = (kind: string) => JSON.stringify({ campaign: "src-camp", final: { kind, round: 0, core: allowed }, coreFile: "core-tasks.json", coreSha256: createHash("sha256").update(coreBody).digest("hex") });
    await writeFile(join(dir, "controls-verdict.json"), verdict("feasibility-only"));
    await assert.rejects(freeze({ repo, campaign: "der-camp", from: "src-camp" }), /did not let providers run/);
    await writeFile(join(dir, "controls-verdict.json"), verdict("providers-may-run"));
    const derived = await freeze({ repo, campaign: "der-camp", from: "src-camp", seed: "ignored" });
    const loaded = await loadFrozen({ repo, campaign: "der-camp", implementation: "must-match" });
    assert.deepEqual(loaded.core.map((t) => t.task.id), allowed, "the allowed core, in frozen order");
    assert.equal(await readFile(derived.paths.pilot, "utf8"), await readFile(source.paths.pilot, "utf8"));
    assert.equal(derived.manifest.seed, source.manifest.seed);
    const verdictBody = await readFile(join(dir, "controls-verdict.json"), "utf8");
    assert.deepEqual(derived.manifest.derivedFrom, { campaign: "src-camp", manifestSha256: source.manifestSha256, verdictSha256: createHash("sha256").update(verdictBody).digest("hex"), coreFile: "core-tasks.json", coreSha256: createHash("sha256").update(coreBody).digest("hex"), tasks: allowed.length });
    await writeFile(join(dir, "controls-verdict.json"), JSON.stringify({ ...JSON.parse(verdictBody), final: { kind: "providers-may-run", round: 0, core: [...allowed, allowed[0]] } }));
    await assert.rejects(freeze({ repo, campaign: "der-dup", from: "src-camp" }), /exactly once/);
    await writeFile(join(dir, "controls-verdict.json"), JSON.stringify({ ...JSON.parse(verdictBody), final: { kind: "providers-may-run", round: 0, core: [...allowed, "hn/not-in-core"] } }));
    await assert.rejects(freeze({ repo, campaign: "der-missing", from: "src-camp" }), /exactly once/);
    await writeFile(join(dir, "controls-verdict.json"), verdictBody);
    assert.deepEqual(derived.manifest.core.replacements, []);
    assert.deepEqual(Object.keys(derived.manifest.inputs).sort(), [...FREEZE_INPUTS].sort());
    await writeFile(source.paths.core, `${coreBody} `);
    await assert.rejects(freeze({ repo, campaign: "der-two", from: "src-camp" }), /frozen task files changed/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a frozen input the public export redacted holds only as the redaction the list names, and the posted campaigns load", async () => {
  const repo = await scratchRepo();
  try {
    await freeze({ repo, campaign: "red-camp" });
    const file = FREEZE_INPUTS[0];
    const frozenBytes = await readFile(join(repo, file));
    const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
    const redacted = `${frozenBytes.toString("utf8")}\n`;
    await writeFile(join(repo, file), redacted);
    // Changed bytes with no redaction entry: refused.
    await assert.rejects(loadFrozen({ repo, campaign: "red-camp", implementation: "may-differ" }), /frozen input changed/);
    const list = (publicSha256: string | null, frozenSha256 = sha(frozenBytes)) => writeFile(join(repo, REDACTED_INPUTS), JSON.stringify([{ path: file, frozenSha256, publicSha256, note: "test" }]));
    await mkdir(join(repo, REDACTED_INPUTS, ".."), { recursive: true });
    await list(sha(redacted));
    await loadFrozen({ repo, campaign: "red-camp", implementation: "may-differ" });
    // An entry for other published bytes, or for other frozen bytes, does not cover this file.
    await list(sha("something else"));
    await assert.rejects(loadFrozen({ repo, campaign: "red-camp", implementation: "may-differ" }), /frozen input changed/);
    await list(sha(redacted), sha("other frozen bytes"));
    await assert.rejects(loadFrozen({ repo, campaign: "red-camp", implementation: "may-differ" }), /frozen input changed/);
    // A removed file holds only while it is absent.
    await list(null);
    await assert.rejects(loadFrozen({ repo, campaign: "red-camp", implementation: "may-differ" }), /frozen input changed/);
    await rm(join(repo, file));
    await loadFrozen({ repo, campaign: "red-camp", implementation: "may-differ" });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
  // The public tree's posted campaigns load against its own redaction list.
  for (const campaign of ["20261125", "20261125c"]) await loadFrozen({ repo: REPO, campaign, implementation: "may-differ" });
});
