// Phase 2b freeze: draws the 60-task core from the held-out core group with pool.ts's allocation, stratified by label,
// and the pilot set (2 per source from the dev group), applies the gradability rule, builds each V3Task and writes the
// task files and a manifest with SHA-256 of every input and of the implementation. Freezing never overwrites.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, normalize, relative } from "node:path";
import { z } from "zod";
import { gateField } from "./grading.ts";
import type { KeyField, Label } from "./match.ts";
import { allocate, LABELS, POOL_SOURCES, unitOf, type PoolSource } from "./pool.ts";
import { RECOMMENDED_FILES, RECOMMENDED_FILES_V31, RECOMMENDED_FILES_V33 } from "./lanes.ts";
import { MATRIX_V32 } from "./matrix.ts";
import { V3_TASK_BOUNDS, v3TaskSchema, type V3Task } from "./task.ts";

export const DRAW_SEED = "v3-draw-20261109";
/** Pilot tasks per source, from the dev group (plan: phase 3). */
export const PILOT_PER_SOURCE = 2;
/** Minimum viable core (plan: Gates). */
export const MIN_CORE = 40;

const strings = z.array(z.string());
export const keyFieldSchema: z.ZodType<KeyField> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), name: z.string(), value: z.string(), variants: strings.optional(), forms: strings.optional() }),
  z.object({ kind: z.literal("identifier"), name: z.string(), value: z.string(), variants: strings.optional(), forms: strings.optional() }),
  z.object({ kind: z.literal("date"), name: z.string(), value: z.string(), instants: strings.optional(), forms: strings.optional() }),
  z.object({ kind: z.literal("text-set"), name: z.string(), items: z.tuple([z.string()], z.string()) }),
]);
const observation = z.object({ field: z.string(), js: z.string().nullable(), noJs: z.string().nullable() });
const plain = z.union([z.object({ status: z.number(), challenge: z.object({ kind: z.enum(["none", "challenge"]) }), finalUrl: z.string() }), z.object({ error: z.string() })]);

/** An admitted screening row from candidates.jsonl: the parts the freeze reads. */
export const admittedRowSchema = z.object({
  source: z.enum(POOL_SOURCES),
  id: z.string().min(1),
  operator: z.string().min(1),
  stack: z.string().min(1),
  status: z.literal("admitted"),
  group: z.enum(["core", "dev"]),
  pageUrl: z.string().min(1),
  outcome: z.object({
    kind: z.literal("screened"),
    plain,
    keyFields: z.array(z.string()),
    observations: z.array(observation),
    result: z.object({ kind: z.literal("admitted"), label: z.enum(LABELS), fields: z.array(keyFieldSchema).length(3) }),
  }),
});
export type AdmittedRow = z.infer<typeof admittedRowSchema>;

/** Reads candidates.jsonl and keeps the admitted rows, each parsed. */
export function parseCandidates(body: string): AdmittedRow[] {
  return body
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      const raw: unknown = JSON.parse(line);
      return z.object({ status: z.string() }).parse(raw).status === "admitted" ? [admittedRowSchema.parse(raw)] : [];
    });
}

/** Task field names: the source key name with `-` as `_` (v3TaskSchema allows `[a-z][a-z0-9_]*`). */
export const taskFieldName = (keyName: string) => keyName.replace(/-/g, "_");

type Describe = { readonly [field: string]: string };
const SOURCE_NAMES: Readonly<Record<PoolSource, string>> = {
  shopify: "Shopify store product",
  mastodon: "Mastodon post",
  appstore: "Apple App Store app",
  steam: "Steam store game",
  github: "GitHub repository",
  hn: "Hacker News item",
  crates: "crates.io crate",
  npm: "npm package",
  bluesky: "Bluesky post",
  huggingface: "Hugging Face model",
};
/**
 * What each field asks for, in bare form. No description names a key value or a preregistered display form; each
 * says which part of what the page shows is wanted (no "Version" prefix, no "@", no path after a domain). A post's
 * date is asked for as the page shows it, not "in UTC": pages show the time in the viewer's zone with no offset, so
 * a UTC day can't be read off them, and the grader accepts the post's day in any real zone (grading.ts zoneDays).
 */
const DESCRIBE: Readonly<Record<PoolSource, Describe>> = {
  shopify: {
    title: "the product's title",
    vendor: "the product's vendor or brand name",
    options: "the names of the product's options (the option names, not their values)",
    sku: "the SKU of the product's first variant",
  },
  appstore: {
    version: 'the app\'s current version number, without the word "Version"',
    seller: "the name of the app's seller",
    genre: "the app's primary category",
    "minimum-os": "the minimum iOS version the app requires, as the version number only",
  },
  npm: {
    version: "the package's latest version number",
    description: "the package's description",
    license: "the package's license, as its SPDX license identifier",
  },
  steam: {
    developer: "the game's developer",
    publisher: "the game's publisher",
    released: "the game's release date",
    genres: "the game's genres",
  },
  github: {
    release: "the tag name of the repository's latest release (the tag itself, not the release title)",
    license: 'the repository\'s license, as its SPDX license identifier without the word "license"',
    language: "the repository's primary programming language",
    description: "the repository's description",
  },
  hn: {
    title: "the story's title",
    author: "the username of the account that submitted the story",
    site: 'the domain of the linked site, bare: no scheme, no "www." and no path',
  },
  crates: {
    version: 'the crate\'s current version number, without a leading "v"',
    description: "the crate's description",
    license: "the crate's license, as an SPDX license expression",
  },
  mastodon: {
    "display-name": "the display name of the post's author",
    username: 'the author\'s username, without the leading "@" and without the server name',
    post: "the full text of the post",
    posted: "the date the post was published, as the page shows it",
  },
  bluesky: {
    "display-name": "the display name of the post's author",
    handle: 'the author\'s handle, without the leading "@"',
    post: "the full text of the post",
    posted: "the date the post was published, as the page shows it",
  },
  huggingface: {
    task: "the model's task (its pipeline tag)",
    library: "the library the model is for",
    license: "the model's license identifier",
  },
};

const FORMAT: Readonly<Record<KeyField["kind"], string>> = {
  text: "a JSON string",
  identifier: "a JSON string, exactly as written",
  date: "a JSON string in the form YYYY-MM-DD",
  "text-set": "a JSON array of strings",
};

/** The task instruction: which page, which fields in which bare form, and nothing from the key. */
export function instructionFor(source: PoolSource, fields: readonly KeyField[]): string {
  const parts = fields.map((f) => {
    const describe = DESCRIBE[source][f.name];
    if (!describe) throw new Error(`No description for ${source} field ${f.name}`);
    return `"${taskFieldName(f.name)}" (${FORMAT[f.kind]}): ${describe}`;
  });
  return `Read this ${SOURCE_NAMES[source]} page and return one JSON object with exactly these fields. ${parts.join("; ")}. Give bare values, not the page's labels around them. Use null for a field the page does not show.`;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export type FieldChoice =
  | { readonly kind: "ok"; readonly fields: readonly [KeyField, KeyField, KeyField]; readonly replaced: readonly { readonly from: string; readonly to: string }[] }
  | { readonly kind: "unusable"; readonly reason: string };

/** The label the screening observations give a set of fields: the hardest field label, as in match.ts `screen`. */
export function labelOf(row: AdmittedRow, names: readonly string[]): Label {
  if ("challenge" in row.outcome.plain && row.outcome.plain.challenge.kind === "challenge") return "protected";
  const obs = names.map((n) => row.outcome.observations.find((o) => o.field === n));
  return obs.every((o) => o?.noJs !== null && o?.noJs !== undefined) ? "static" : "js";
}

/**
 * The gradability rule: a chosen field that fails `gateField` is replaced by the entity's next visible field, in
 * the source's key order, from its saved observations. A replacement needs a saved key value to be gated and must
 * leave the frozen label unchanged. Screening rows carry key values only for the three chosen fields, so in the
 * phase 1b pool no replacement field exists and an entity with an ungradable field is replaced instead.
 */
export function chooseFields(row: AdmittedRow, savedKeys: readonly KeyField[] = row.outcome.result.fields): FieldChoice {
  const chosen = [...row.outcome.result.fields];
  const replaced: { from: string; to: string }[] = [];
  const used = new Set(chosen.map((f) => f.name));
  const candidates = row.outcome.keyFields.filter((n) => !used.has(n));
  for (let i = 0; i < chosen.length; i++) {
    const field = chosen[i];
    if (!field || gateField(row.source, field).pass) continue;
    let replacement: KeyField | null = null;
    while (candidates.length > 0 && replacement === null) {
      const name = candidates.shift() ?? "";
      const visible = row.outcome.observations.find((o) => o.field === name)?.js != null;
      const key = savedKeys.find((k) => k.name === name);
      if (!visible || !key || !gateField(row.source, key).pass) continue;
      const names = chosen.map((f, j) => (j === i ? name : f.name));
      if (labelOf(row, names) !== row.outcome.result.label) continue;
      replacement = key;
    }
    if (!replacement) return { kind: "unusable", reason: `field ${field.name} fails the gradability gate and no visible, gradable replacement with a saved key is left` };
    replaced.push({ from: field.name, to: replacement.name });
    chosen[i] = replacement;
  }
  const [a, b, c] = chosen;
  if (!a || !b || !c) throw new Error("three fields expected");
  return { kind: "ok", fields: [a, b, c], replaced };
}

export const frozenTaskSchema = z.object({
  task: v3TaskSchema,
  source: z.enum(POOL_SOURCES),
  entityId: z.string().min(1),
  operator: z.string().min(1),
  stack: z.string().min(1),
  label: z.enum(LABELS),
  group: z.enum(["core", "dev"]),
  /** Source key names, in task field order (`display-name` for the task's `display_name`). */
  keyNames: z.tuple([z.string(), z.string(), z.string()]),
  /** The key at screening: the oldest value the stale-content tag compares against. */
  screeningKey: z.tuple([keyFieldSchema, keyFieldSchema, keyFieldSchema]),
  replacedFields: z.array(z.object({ from: z.string(), to: z.string() })),
});
export type FrozenTask = z.infer<typeof frozenTaskSchema>;
export const frozenTasksSchema = z.array(frozenTaskSchema);

/** The screened final URL, when it differs from the page URL, is the task's one redirect target. */
function redirectTargets(row: AdmittedRow): string[] {
  const plainOut = row.outcome.plain;
  if (!("finalUrl" in plainOut) || plainOut.finalUrl === row.pageUrl) return [];
  return [plainOut.finalUrl];
}

export function buildFrozenTask(row: AdmittedRow, savedKeys?: readonly KeyField[]): { readonly kind: "ok"; readonly frozen: FrozenTask } | { readonly kind: "unusable"; readonly reason: string } {
  const choice = chooseFields(row, savedKeys);
  if (choice.kind === "unusable") return choice;
  const [a, b, c] = choice.fields;
  const spec = (f: KeyField) => ({ name: taskFieldName(f.name), kind: f.kind });
  const task: V3Task = v3TaskSchema.parse({
    id: `${row.source}/${row.id}`,
    family: row.source,
    site: row.operator,
    instruction: instructionFor(row.source, choice.fields),
    pageUrl: row.pageUrl,
    redirectTargets: redirectTargets(row).slice(0, V3_TASK_BOUNDS.redirectTargets),
    fields: [spec(a), spec(b), spec(c)],
  });
  return {
    kind: "ok",
    frozen: {
      task,
      source: row.source,
      entityId: row.id,
      operator: row.operator,
      stack: row.stack,
      label: row.outcome.result.label,
      group: row.group,
      keyNames: [a.name, b.name, c.name],
      screeningKey: [a, b, c],
      replacedFields: [...choice.replaced],
    },
  };
}

export type Stratum = { readonly source: PoolSource; readonly label: Label };
const stratumKey = (s: Stratum) => `${s.source}/${s.label}`;
const entityKey = (r: Pick<AdmittedRow, "source" | "id">) => `${r.source}:${r.id}`;

/** A stratum's entities in draw order: SHA-256(seed + unit), the split's unit (store, server or entity). */
export function drawOrder(seed: string, rows: readonly AdmittedRow[]): AdmittedRow[] {
  return [...rows].sort((a, b) => (sha(seed + unitOf(a)) < sha(seed + unitOf(b)) ? -1 : 1));
}

export type Skipped = {
  readonly entity: string;
  readonly stratum: string;
  readonly reason: string;
  /** The entity drawn in its place, or null when it was itself a replacement or the stratum ran out. */
  readonly replacedBy: string | null;
};

/**
 * An entity the allocation drew that the freeze could not use, and the entity (and its task) drawn in its place by
 * the same seed; null when the stratum ran out. The report lists these (measure/v3.ts `freeze.replacements`).
 */
export type Replacement = {
  readonly set: "core" | "pilot";
  readonly stratum: string;
  readonly dropped: string;
  readonly reason: string;
  readonly replacement: { readonly entity: string; readonly taskId: string } | null;
};
export const replacementSchema = z.object({
  set: z.enum(["core", "pilot"]),
  stratum: z.string(),
  dropped: z.string(),
  reason: z.string(),
  replacement: z.object({ entity: z.string(), taskId: z.string() }).nullable(),
}) satisfies z.ZodType<Replacement>;

/**
 * Walks a stratum in draw order and takes the first `n` usable entities not already used. The allocation draws the
 * first `n` positions; each unusable one among them is replaced, in order, by the usable entities taken past
 * position `n`, so a replacement always comes from the pool by the same seed.
 */
function take(input: { readonly seed: string; readonly rows: readonly AdmittedRow[]; readonly n: number; readonly used: ReadonlySet<string>; readonly set: Replacement["set"] }): { readonly taken: FrozenTask[]; readonly skipped: Skipped[]; readonly replacements: Replacement[] } {
  const taken: FrozenTask[] = [];
  const skipped: { entity: string; stratum: string; reason: string; drawn: boolean }[] = [];
  const pastN: FrozenTask[] = [];
  let position = 0;
  for (const row of drawOrder(input.seed, input.rows)) {
    if (taken.length >= input.n) break;
    if (input.used.has(entityKey(row))) continue;
    const drawn = position++ < input.n;
    const built = buildFrozenTask(row);
    if (built.kind === "unusable") {
      skipped.push({ entity: entityKey(row), stratum: stratumKey({ source: row.source, label: row.outcome.result.label }), reason: built.reason, drawn });
      continue;
    }
    taken.push(built.frozen);
    if (!drawn) pastN.push(built.frozen);
  }
  const replacements: Replacement[] = [];
  const out = skipped.map(({ drawn, ...s }): Skipped => {
    if (!drawn) return { ...s, replacedBy: null };
    const next = pastN.shift();
    const replacement = next ? { entity: entityKey({ source: next.source, id: next.entityId }), taskId: next.task.id } : null;
    replacements.push({ set: input.set, stratum: s.stratum, dropped: s.entity, reason: s.reason, replacement });
    return { ...s, replacedBy: replacement?.entity ?? null };
  });
  return { taken, skipped: out, replacements };
}

export type Draw = {
  readonly allocation: Readonly<Record<string, Readonly<Record<Label, number>>>>;
  readonly tasks: readonly FrozenTask[];
  readonly skipped: readonly Skipped[];
  readonly replacements: readonly Replacement[];
};

/** The core draw: pool.ts's allocation on the core pool, then each (source, label) stratum walked in draw order. */
export function drawCore({ seed, rows, includedSources }: { seed: string; rows: readonly AdmittedRow[]; includedSources: ReadonlySet<PoolSource> }): Draw {
  const core = rows.filter((r) => r.group === "core" && includedSources.has(r.source));
  const pool = new Map<PoolSource, Record<Label, number>>();
  for (const r of core) {
    const counts = pool.get(r.source) ?? { static: 0, js: 0, protected: 0 };
    counts[r.outcome.result.label]++;
    pool.set(r.source, counts);
  }
  const allocation = allocate({ seed, pool });
  const tasks: FrozenTask[] = [];
  const skipped: Skipped[] = [];
  const replacements: Replacement[] = [];
  for (const source of POOL_SOURCES) {
    const byLabel = allocation.get(source);
    if (!byLabel) continue;
    for (const label of LABELS) {
      const got = take({ seed, rows: core.filter((r) => r.source === source && r.outcome.result.label === label), n: byLabel[label], used: new Set(), set: "core" });
      tasks.push(...got.taken);
      skipped.push(...got.skipped);
      replacements.push(...got.replacements);
    }
  }
  return { allocation: Object.fromEntries(allocation), tasks, skipped, replacements };
}

/** The pilot set: the first 2 usable entities per source from the dev group, in draw order (not stratified). */
export function drawPilot({ seed, rows }: { seed: string; rows: readonly AdmittedRow[] }): Omit<Draw, "allocation"> {
  const tasks: FrozenTask[] = [];
  const skipped: Skipped[] = [];
  const replacements: Replacement[] = [];
  for (const source of POOL_SOURCES) {
    const got = take({ seed, rows: rows.filter((r) => r.group === "dev" && r.source === source), n: PILOT_PER_SOURCE, used: new Set(), set: "pilot" });
    tasks.push(...got.taken);
    skipped.push(...got.skipped);
    replacements.push(...got.replacements);
  }
  return { tasks, skipped, replacements };
}

/**
 * Replacements for tasks dropped in the control repair round: per dropped task, the next usable entity in its own
 * stratum's draw order that no core task (kept, dropped or already drawn) has used.
 */
export function drawReplacements({ seed, rows, includedSources, used, dropped }: { seed: string; rows: readonly AdmittedRow[]; includedSources: ReadonlySet<PoolSource>; used: ReadonlySet<string>; dropped: readonly FrozenTask[] }): { readonly replacements: readonly { readonly dropped: string; readonly replacement: FrozenTask | null }[] } {
  const taken = new Set(used);
  const core = rows.filter((r) => r.group === "core" && includedSources.has(r.source));
  return {
    replacements: dropped.map((d) => {
      const stratum = core.filter((r) => r.source === d.source && r.outcome.result.label === d.label);
      const [next] = take({ seed, rows: stratum, n: 1, used: taken, set: "core" }).taken;
      if (next) taken.add(`${next.source}:${next.entityId}`);
      return { dropped: d.task.id, replacement: next ?? null };
    }),
  };
}

const counts = (tasks: readonly FrozenTask[], key: (t: FrozenTask) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const t of tasks) out[key(t)] = (out[key(t)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
};
export const describeSet = (tasks: readonly FrozenTask[]) => ({
  tasks: tasks.length,
  bySource: counts(tasks, (t) => t.source),
  byLabel: counts(tasks, (t) => t.label),
  bySourceLabel: counts(tasks, (t) => `${t.source}/${t.label}`),
});

// ---------- Implementation and input hashes ----------

const IMPORT = /from\s+["'](\.{1,2}\/[^"']+)["']/g;

export const WORKSHEET_V3 = "results/campaign-v3/budget-worksheet.md";
export const WORKSHEET_V31 = "results/campaign-v3/budget-worksheet-v3.1.md";
export const WORKSHEET_V32 = "results/campaign-v3/budget-worksheet-v3.2.md";

/**
 * The implementation the campaign runs: every non-test TypeScript file under src/, plus the measure/ files src/
 * imports, directly or through other measure files, plus the dependency lock. Paths are relative to `repo`.
 */
export async function implementationFiles(repo: string): Promise<string[]> {
  const src = (await readdir(join(repo, "src"), { recursive: true })).filter((p) => p.endsWith(".ts") && !p.endsWith(".test.ts")).map((p) => join("src", p));
  const files = new Set(src);
  const queue = [...src];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const body = await readFile(join(repo, file), "utf8");
    for (const m of body.matchAll(IMPORT)) {
      const target = normalize(join(dirname(file), m[1] ?? ""));
      if (!target.startsWith("measure/") || files.has(target)) continue;
      files.add(target);
      queue.push(target);
    }
  }
  return [...files, "package.json", "package-lock.json"].sort();
}

export async function hashFiles(repo: string, files: readonly string[]): Promise<{ readonly sha256: string; readonly files: Readonly<Record<string, string>> }> {
  const whole = createHash("sha256");
  const out: Record<string, string> = {};
  for (const file of [...files].sort()) {
    const body = await readFile(join(repo, file));
    out[file] = createHash("sha256").update(body).digest("hex");
    whole.update(`${file}\n${out[file]}\n`);
  }
  return { sha256: whole.digest("hex"), files: out };
}

/** Inputs whose bytes the frozen task files depend on, or that the campaign reads later. */
export const FREEZE_INPUTS = [
  "results/campaign-v3/candidates.jsonl",
  "results/campaign-v3/split.json",
  "results/campaign-v3/pool.json",
  "results/campaign-v3/gradability.json",
  MATRIX_V32,
  WORKSHEET_V32,
  "results/campaign-v3/balances-20261125b.json",
  ...RECOMMENDED_FILES,
] as const;

export const WORKSHEET_V33 = "results/campaign-v3/budget-worksheet-v3.3.md";
/**
 * Inputs of a v3.3 freeze: the later add-on run that makes Spider runnable on a posted campaign's tasks. The same
 * screening files and v3.2 settings matrix; the v3.3 worksheet (Spider's run verdict and wallet cap) and its balance
 * read take the v3.2 worksheet's place, and Spider's recommended-lane file joins the six. Chosen with `inputs: "v3.3"`;
 * a freeze without it pins FREEZE_INPUTS, as before.
 */
export const FREEZE_INPUTS_V33 = [
  "results/campaign-v3/candidates.jsonl",
  "results/campaign-v3/split.json",
  "results/campaign-v3/pool.json",
  "results/campaign-v3/gradability.json",
  MATRIX_V32,
  WORKSHEET_V33,
  "results/campaign-v3/balances-20261215.json",
  ...RECOMMENDED_FILES_V33,
] as const;
export const INPUT_SETS = { "v3.2": FREEZE_INPUTS, "v3.3": FREEZE_INPUTS_V33 } as const;
export type InputSet = keyof typeof INPUT_SETS;

/**
 * The affordability worksheet a frozen campaign was planned with. Campaigns frozen before v3.1 list the original
 * worksheet among their inputs; later ones list the v3.1 worksheet. Earlier campaigns keep reading their own bytes.
 */
export function worksheetOf(manifest: { readonly inputs: Readonly<Record<string, string>> }): string {
  const found = [WORKSHEET_V33, WORKSHEET_V32, WORKSHEET_V31, WORKSHEET_V3].filter((p) => p in manifest.inputs);
  const first = found[0];
  if (!first) throw new Error("the freeze manifest lists no budget worksheet");
  return first;
}

/** Whether the campaign froze the recommended-lane configs, so its provider phases run both lanes. */
export const hasRecommendedLane = (manifest: { readonly inputs: Readonly<Record<string, string>> }) => RECOMMENDED_FILES_V31.every((f) => f in manifest.inputs);

export const CAMPAIGN_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
export type CampaignPaths = { readonly dir: string; readonly core: string; readonly pilot: string; readonly manifest: string };
export function campaignPaths(repo: string, campaign: string): CampaignPaths {
  if (!CAMPAIGN_ID.test(campaign)) throw new Error(`campaign ids use [a-z0-9-]: ${campaign}`);
  const dir = join(repo, "results", "campaign-v3", campaign);
  return { dir, core: join(dir, "core-tasks.json"), pilot: join(dir, "pilot-tasks.json"), manifest: join(dir, "freeze-manifest.json") };
}

const splitSchema = z.object({ seed: z.string(), sources: z.record(z.string(), z.object({ includedInCorePool: z.boolean() })) });
const gradabilitySchema = z.object({ failures: z.array(z.object({ source: z.string(), id: z.string(), field: z.string() })) });

const exists = async (path: string) => {
  try {
    await readFile(path);
    return true;
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return false;
    throw e;
  }
};

const replacedFieldsOf = (tasks: readonly FrozenTask[]) => tasks.filter((t) => t.replacedFields.length > 0).map((t) => ({ task: t.task.id, replaced: t.replacedFields }));
const replacedFieldsSchema = z.array(z.object({ task: z.string(), replaced: z.array(z.object({ from: z.string(), to: z.string() })) }));

const verdictSchema = z.object({ coreFile: z.string(), coreSha256: z.string(), final: z.object({ kind: z.string(), core: z.array(z.string()).optional() }) });

/** The core a frozen campaign's controls let providers run on, in its frozen order, and that campaign's pilot. */
async function allowedCoreOf(repo: string, source: string) {
  const src = await loadFrozen({ repo, campaign: source, implementation: "may-differ" });
  const verdictBody = await readFile(join(src.paths.dir, "controls-verdict.json"), "utf8");
  const verdict = verdictSchema.parse(JSON.parse(verdictBody));
  if (verdict.final.kind !== "providers-may-run" || !verdict.final.core) throw new Error(`campaign ${source}'s controls did not let providers run`);
  const body = await readFile(join(src.paths.dir, verdict.coreFile), "utf8");
  if (sha(body) !== verdict.coreSha256) throw new Error(`${verdict.coreFile} of campaign ${source} changed since its controls ran`);
  const allowed = new Set(verdict.final.core);
  const all = frozenTasksSchema.parse(JSON.parse(body));
  const core = all.filter((t) => allowed.has(t.task.id));
  if (new Set(all.map((t) => t.task.id)).size !== all.length || allowed.size !== verdict.final.core.length || core.length !== allowed.size) throw new Error(`campaign ${source}'s controls verdict doesn't name each of its core tasks exactly once`);
  return { src, core, derivedFrom: { campaign: source, manifestSha256: src.manifestSha256, verdictSha256: sha(verdictBody), coreFile: verdict.coreFile, coreSha256: verdict.coreSha256, tasks: core.length } };
}

/**
 * Freezes a campaign. Refuses when any of its files already exists. With `from`, nothing is drawn: the core is the
 * source campaign's provider-eligible core after its controls, and the pilot is its pilot, so new code and inputs
 * rerun the same tasks under a new implementation hash.
 */
export async function freeze({ repo, campaign, seed = DRAW_SEED, now = new Date(), from, inputs: inputSet = "v3.2" }: { repo: string; campaign: string; seed?: string; now?: Date; from?: string; inputs?: InputSet }) {
  const paths = campaignPaths(repo, campaign);
  for (const p of [paths.core, paths.pilot, paths.manifest]) if (await exists(p)) throw new Error(`refusing to overwrite ${relative(repo, p)}: campaign ${campaign} is already frozen`);
  const read = (p: string) => readFile(join(repo, p), "utf8");
  const rows = parseCandidates(await read("results/campaign-v3/candidates.jsonl"));
  const split = splitSchema.parse(JSON.parse(await read("results/campaign-v3/split.json")));
  const includedSources = new Set(POOL_SOURCES.filter((s) => split.sources[s]?.includedInCorePool === true));
  // The gate is recomputed here; the saved gradability report must name exactly the same failing fields.
  const failing = rows.flatMap((r) => r.outcome.result.fields.filter((f) => !gateField(r.source, f).pass).map((f) => `${r.source}:${r.id}/${f.name}`)).sort();
  const reported = gradabilitySchema.parse(JSON.parse(await read("results/campaign-v3/gradability.json"))).failures.map((f) => `${f.source}:${f.id}/${f.field}`).sort();
  if (JSON.stringify(failing) !== JSON.stringify(reported)) throw new Error(`gradability.json disagrees with the gate: ${JSON.stringify({ failing, reported })}`);

  const derived = from ? await allowedCoreOf(repo, from) : null;
  const campaignSeed = derived?.src.manifest.seed ?? seed;
  const core = derived ? { tasks: derived.core, allocation: null, skipped: [], replacements: [] } : drawCore({ seed, rows, includedSources });
  const pilot = derived ? { tasks: derived.src.pilot, skipped: [], replacements: [] } : drawPilot({ seed, rows });
  const coreIds = new Set(core.tasks.map((t) => t.task.id));
  if (pilot.tasks.some((t) => coreIds.has(t.task.id))) throw new Error("a pilot task is in the core");
  const coreBody = `${JSON.stringify(core.tasks, null, 2)}\n`;
  const pilotBody = `${JSON.stringify(pilot.tasks, null, 2)}\n`;
  const inputs = await hashFiles(repo, INPUT_SETS[inputSet]);
  const implementation = await hashFiles(repo, await implementationFiles(repo));
  const manifest = {
    profile: "v3",
    campaign,
    seed: campaignSeed,
    frozenAt: now.toISOString(),
    ...(derived ? { derivedFrom: derived.derivedFrom } : {}),
    rule: derived ? `Derived from campaign ${derived.derivedFrom.campaign}: the core is its provider-eligible core after its controls (${derived.derivedFrom.coreFile}), in frozen order, and the pilot is its pilot. Nothing is drawn.` : "Core: pool.ts allocate() on the core group of every source included in the core pool, each (source, label) stratum walked in SHA-256(seed + unit) order. Pilot: the first 2 usable dev entities per source in the same order. A field failing gateField is replaced by the entity's next visible field with a saved, gradable key and an unchanged label; if none is left the entity is replaced by the next in its stratum.",
    inputs: inputs.files,
    implementation: { sha256: implementation.sha256, files: implementation.files },
    gradability: { failingFields: failing },
    core: { file: "core-tasks.json", sha256: sha(coreBody), allocation: core.allocation, ...describeSet(core.tasks), skipped: core.skipped, replacements: core.replacements, replacedFields: replacedFieldsOf(core.tasks) },
    pilot: { file: "pilot-tasks.json", sha256: sha(pilotBody), ...describeSet(pilot.tasks), taskIds: pilot.tasks.map((t) => t.task.id), skipped: pilot.skipped, replacements: pilot.replacements, replacedFields: replacedFieldsOf(pilot.tasks) },
    minimumCoreGate: { minimum: MIN_CORE, tasks: core.tasks.length, pass: core.tasks.length >= MIN_CORE },
  };
  const manifestBody = `${JSON.stringify(manifest, null, 2)}\n`;
  await mkdir(paths.dir, { recursive: true });
  // `wx`: a concurrent freeze of the same campaign fails rather than overwrites.
  await writeFile(paths.core, coreBody, { flag: "wx" });
  await writeFile(paths.pilot, pilotBody, { flag: "wx" });
  await writeFile(paths.manifest, manifestBody, { flag: "wx" });
  return { paths, manifest, manifestSha256: sha(manifestBody) };
}

const manifestSchema = z.object({
  campaign: z.string(),
  seed: z.string(),
  inputs: z.record(z.string(), z.string()),
  implementation: z.object({ sha256: z.string(), files: z.record(z.string(), z.string()) }),
  core: z.object({ file: z.string(), sha256: z.string(), replacements: z.array(replacementSchema), replacedFields: replacedFieldsSchema }),
  pilot: z.object({ file: z.string(), sha256: z.string(), replacements: z.array(replacementSchema), replacedFields: replacedFieldsSchema }),
  minimumCoreGate: z.object({ pass: z.boolean() }),
  derivedFrom: z.object({ campaign: z.string(), manifestSha256: z.string(), verdictSha256: z.string(), coreFile: z.string(), coreSha256: z.string(), tasks: z.number().int() }).optional(),
});
export type FreezeManifest = z.infer<typeof manifestSchema>;

/**
 * The public export's list of frozen inputs it redacted (results/campaign-v3/redacted-inputs.json): a withheld
 * provider's rows taken out of a file, or a withheld provider's own file removed (`publicSha256: null`). Each entry pins
 * the frozen bytes' hash it was checked against and the hash of the bytes published. A tree without the list (the
 * private one) has no redactions, so every pin there is strict.
 */
export const REDACTED_INPUTS = "results/campaign-v3/redacted-inputs.json";
const redactionSchema = z.array(z.object({ path: z.string(), frozenSha256: z.string(), publicSha256: z.string().nullable() }).passthrough());
export type Redaction = z.infer<typeof redactionSchema>[number];

export async function readRedactions(repo: string): Promise<readonly Redaction[]> {
  try {
    return redactionSchema.parse(JSON.parse(await readFile(join(repo, REDACTED_INPUTS), "utf8")));
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return [];
    throw e;
  }
}

/**
 * Whether a frozen input still holds its pin: its bytes hash to the pin, or the redaction list names exactly this
 * redaction of the pinned bytes (the published hash, or a removed file that is indeed absent). Nothing else passes.
 */
export async function inputHolds({ repo, file, hash, redactions }: { repo: string; file: string; hash: string; redactions: readonly Redaction[] }): Promise<boolean> {
  let actual: string | null;
  try {
    actual = createHash("sha256").update(await readFile(join(repo, file))).digest("hex");
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) throw e;
    actual = null;
  }
  if (actual === hash) return true;
  return redactions.some((r) => r.path === file && r.frozenSha256 === hash && r.publicSha256 === actual);
}

/**
 * Loads a frozen campaign and checks its bytes: the task files and every input must match the manifest. With
 * `implementation: "must-match"` (controls and the core run) the implementation must too; the pilot may run fixed code.
 */
export async function loadFrozen({ repo, campaign, implementation }: { repo: string; campaign: string; implementation: "must-match" | "may-differ" }) {
  const paths = campaignPaths(repo, campaign);
  const manifestBody = await readFile(paths.manifest, "utf8");
  const manifest = manifestSchema.parse(JSON.parse(manifestBody));
  const coreBody = await readFile(paths.core, "utf8");
  const pilotBody = await readFile(paths.pilot, "utf8");
  if (sha(coreBody) !== manifest.core.sha256 || sha(pilotBody) !== manifest.pilot.sha256) throw new Error("frozen task files changed since the freeze");
  const redactions = await readRedactions(repo);
  for (const [file, hash] of Object.entries(manifest.inputs)) if (!(await inputHolds({ repo, file, hash, redactions }))) throw new Error(`frozen input changed: ${file}`);
  const current = await hashFiles(repo, await implementationFiles(repo));
  const implementationMatches = current.sha256 === manifest.implementation.sha256;
  if (implementation === "must-match" && !implementationMatches) {
    const changed = Object.keys({ ...current.files, ...manifest.implementation.files }).filter((f) => current.files[f] !== manifest.implementation.files[f]);
    throw new Error(`implementation changed since the freeze (${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ", ..." : ""}); freeze a new campaign`);
  }
  return {
    paths,
    manifest,
    manifestSha256: sha(manifestBody),
    core: frozenTasksSchema.parse(JSON.parse(coreBody)),
    pilot: frozenTasksSchema.parse(JSON.parse(pilotBody)),
    implementation: { frozen: manifest.implementation.sha256, current: current.sha256, matches: implementationMatches },
  };
}
