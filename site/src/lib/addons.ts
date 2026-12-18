import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { addonSchema, type Addon, type Row } from "@/lib/campaign-schema";
import { day } from "@/lib/format";
import { probeSchema, type Probe } from "@/lib/provider-tracks";
import { refuseQuickFolder } from "@/lib/quick-guard";
import { results } from "@/lib/results";
import { addonRunSchema, rerunSchema, v3, type V3AddonRun, type V3Interval, type V3Rerun } from "@/lib/v3";
import { trackSchema, type V3Track } from "@/lib/v3-tracks";

/**
 * Turns the harness's report files into rows. scripts/campaigns.mts uses it for the campaigns themselves and for the
 * add-on runs: folders in src/data/addons/ and the `addons` list in v3.json. Scores, intervals, costs and times are
 * copied, never computed.
 */

export const pair = (ci: V3Interval | undefined): [number, number] | null => (ci && ci[0] !== null && ci[1] !== null ? [ci[0], ci[1]] : null);
export const dayOf = (campaign: string): string => `${campaign.slice(0, 4)}-${campaign.slice(4, 6)}-${campaign.slice(6, 8)}`;
export const blank = { ci: null, tier: null, p95Ms: null, responseRate: null, settings: "default settings", recommended: null, breakdown: [], laterRun: null, separateRun: null } satisfies Partial<Row>;

/** The setting names a recommended request switches on. */
export const requestText = (request: Record<string, unknown>): string => Object.entries(request).map(([k, v]) => (v === true ? k.split(".").at(-1) : `${k.split(".").at(-1)}: ${String(v)}`)).join(", ");

export function scrapeRow(entry: V3Rerun["entry"], agent: { rate: number | null; successes: number; tasks: number; operatorCi: V3Interval }): Row {
  if (agent.rate === null) throw new Error(`${entry.provider} has no agent score`);
  return { ...blank, provider: entry.provider, rate: agent.rate, successes: agent.successes, tasks: agent.tasks, ci: pair(agent.operatorCi), costUsd: entry.cost.perSolvedAgent, medianMs: entry.latency.p50Ms, p95Ms: entry.latency.p95Ms, responseRate: entry.raw.rate };
}

export function taskRow(p: V3Track["providers"][number]): Row {
  if (p.agentShared === null || p.rawShared === null) throw new Error(`${p.provider} is ranked without a shared score`);
  return { ...blank, provider: p.provider, rate: p.agentShared, successes: null, tasks: p.rawShared.tasks, costUsd: p.usdPerSolvedRawTask, medianMs: p.latencyMs.p50, p95Ms: p.latencyMs.p95, responseRate: p.rawShared.rate };
}

export const probeRow = (p: Probe["providers"][number]): Row => ({
  ...blank,
  provider: p.provider,
  rate: p.passRate,
  successes: p.pass,
  tasks: p.calls,
  costUsd: p.usdPer1k,
  medianMs: p.p50Ms,
  p95Ms: p.p95Ms,
  settings: p.costBasis === "reported" ? "price as reported" : p.costBasis === "list-price" ? "price from its list" : "price as reported and from its list",
  breakdown: Object.entries(p.families).map(([name, f]) => ({ name, pass: f.pass, total: f.total })),
});

const names = new Map([...results.tracks.flatMap((t) => t.providers.map((p) => [p.id, p.label] as const)), ...v3.providers.map((p) => [p.id, p.name] as const)]);

export const callNotes = (p: Probe): string[] =>
  p.providers.flatMap((x) =>
    Object.entries(x.errors).map(([kind, n]) => `${names.get(x.provider) ?? x.provider}${p.separateRun ? `, run separately on ${day(p.separateRun.date)}` : ""}: ${n} of ${x.calls} calls failed (${kind}), counted as ${n === 1 ? "a miss" : "misses"}.`),
  );

type AddonTrack = z.input<typeof addonSchema>["tracks"][number];
const unmarked = ({ laterRun: _, ...row }: Row): AddonTrack["rows"][number] => row;

const probeRows = (id: string, p: Probe): AddonTrack => ({
  id,
  rows: p.providers.map((x) => unmarked({ ...probeRow(x), separateRun: p.separateRun ? { campaign: p.campaign, ...p.separateRun } : null })),
  notes: callNotes(p),
});

/** A v3 scrape add-on's row: its default lane, with the recommended lane beside it when that ran. */
function laterScrape(run: V3Rerun | V3AddonRun): Row {
  const row = scrapeRow(run.entry, run.agent);
  if (!("lanes" in run)) return row;
  const better = run.lanes.find((l) => l.lane === "recommended")?.agent;
  return { ...row, recommended: better && better.rate !== null ? { rate: better.rate, ci: pair(better.operatorCi), settings: requestText(run.recommended?.request ?? {}) } : null };
}

/** The upstream model endpoint, as scripts/v3-site-data.mjs names it. */
const POSTED_BACKEND = "openai-compatible-proxy";

/** An entry of v3.json's `addons` list as an add-on. Its note is built from what the run recorded about itself. */
export function v3AddonRun(run: V3AddonRun): Addon {
  const ran = v3.summary.eligible.tasks;
  const left = ran - run.eligibleTasks;
  if (run.modelBackend !== POSTED_BACKEND && !run.fidelity?.pass) throw new Error(`${run.campaign} reached the model through ${run.modelBackend} and records no passing fidelity gate.`);
  return addonSchema.parse({
    format: 1,
    addsTo: "v3",
    campaign: run.campaign,
    date: run.lastWindowAt.slice(0, 10),
    note: [
      `Web Data Bench ran it on the same ${ran} frozen tasks, with the same grader.`,
      // A score on fewer tasks than the posted rows must say how many were dropped, that the posted rows dropped none,
      // and what it comes to when the dropped tasks count as failures.
      ...(left > 0
        ? [
            `It is scored on ${run.eligibleTasks} of them. The other ${left} ${left === 1 ? "was" : "were"} left out because the key or the page changed, or could not be read, during this run.`,
            `The posted providers were scored on all ${ran}, with none left out.`,
            `Counting the ${left} as failures, it got ${Number.isInteger(run.agent.successes) ? run.agent.successes : run.agent.successes.toFixed(1)} of ${ran} (${Math.round((100 * run.agent.successes) / ran)}%).`,
          ]
        : []),
      ...(run.modelBackend === POSTED_BACKEND ? [] : ["The agent's model was reached through a different client. The control tasks showed no gap between the two clients that rules out chance."]),
    ].join(" "),
    providers: [{ id: run.provider, name: nameOf(run.provider, `${run.campaign} in v3.json`) }],
    tracks: [{ id: "scrape", rows: [unmarked(laterScrape(run))] }],
    sources: [`results/${run.runId}`],
  });
}

function nameOf(id: string, where: string): string {
  const name = names.get(id);
  if (!name) throw new Error(`${where}: no display name for provider ${id}. Add an addon.json beside the file with "providers": [{ "id": "${id}", "name": "..." }].`);
  return name;
}

/** One entry of `tracks` in a summary.json built under docs/MEASURE-v2.md: every provider's row, and the gaps. */
const measuredMetric = z.object({ successes: z.number(), tasks: z.number(), rate: z.number().nullable(), ci: z.tuple([z.number().nullable(), z.number().nullable()]) });
export const measuredTrackSchema = z.object({
  track: z.string(),
  coreTasks: z.number(),
  providers: z.array(z.object({ provider: z.string(), tier: z.enum(["top", "below"]), agent: measuredMetric, retrieval: measuredMetric, costPerSuccessUsd: z.number().nullable(), medianMs: z.number().nullable() })),
  gaps: z.array(z.object({ provider: z.string(), reference: z.string(), difference: z.number().nullable(), ci: z.tuple([z.number().nullable(), z.number().nullable()]), resolved: z.boolean() })),
});
const isMeasured = (file: unknown): boolean => typeof file === "object" && file !== null && "coreTasks" in file && "providers" in file;

/**
 * A later run on a v2 track: the rows of the add-on's own providers, from a build that measured them beside the posted
 * rows. The build must be the posted one with those providers added and nothing else moved, so every other row in the
 * file has to be the row the site already shows: same tasks, same score. Its tier is the same too, unless the add-on is
 * a rerun (it has rowIds) that now leads. Then the tiers and gaps of the whole track move together, as `standing`.
 */
function measuredRows(id: string, file: unknown, added: readonly string[], where: string, rowIds: Readonly<Record<string, string>> = {}): AddonTrack {
  const t = measuredTrackSchema.parse(file);
  // A provider that already has a posted row keeps it in the file under its own id. Its later row has another id.
  const idIn = (provider: string): string => rowIds[provider] ?? provider;
  const providerOf = (row: string): string => added.find((p) => idIn(p) === row) ?? row;
  if (t.track !== id) throw new Error(`${where} holds the ${t.track} track, not ${id}.`);
  const posted = results.tracks.find((x) => x.id === id);
  if (!posted) throw new Error(`${where}: the v2 campaign has no ${id} track.`);
  if (posted.tasks !== t.coreTasks) throw new Error(`${where} scores ${t.coreTasks} tasks and the posted ${id} track has ${posted.tasks}, so it is not the same frozen set.`);
  const leader = t.providers.find((p) => !t.gaps.some((g) => g.provider === p.provider))?.provider;
  const leads = leader !== undefined && added.some((p) => idIn(p) === leader);
  const rerun = added.length > 0 && added.every((p) => rowIds[p] !== undefined && rowIds[p] !== p);
  for (const p of posted.providers) {
    if (!p.agent || (added.includes(p.id) && idIn(p.id) === p.id)) continue;
    const now = t.providers.find((x) => x.provider === p.id);
    if (!now || now.agent.successes !== p.agent.successes || now.agent.tasks !== p.agent.tasks) throw new Error(`${where}: ${p.id}'s ${id} score differs from the posted one. A later run must leave every other row as it was.`);
    const tier = posted.detected.some((d) => d.provider === p.label) ? "below" : "top";
    if (now.tier !== tier && !(rerun && leads)) throw new Error(`${where}: adding ${added.join(", ")} moves ${p.id} to the ${now.tier} tier on ${id}. Rebuild src/data/results.json from this build so the whole track changes together.`);
  }
  // The posted gaps are measured against the posted leader. If an added provider now leads, they no longer hold.
  // A rerun carries the track's new gaps with it. Any other add-on needs the posted file rebuilt.
  if (leads && !rerun && posted.detected.length) throw new Error(`${where}: ${leader} now leads ${id}, and the posted gaps are measured against another provider. Rebuild src/data/results.json from this build so the whole track changes together.`);
  const rows = added.map((provider) => {
    const p = t.providers.find((x) => x.provider === idIn(provider));
    if (!p || p.agent.rate === null) throw new Error(`${where} has no ${id} score for ${idIn(provider)}.`);
    return unmarked({ ...blank, provider, rate: p.agent.rate, successes: p.agent.successes, tasks: p.agent.tasks, ci: pair(p.agent.ci), tier: p.tier, costUsd: p.costPerSuccessUsd, medianMs: p.medianMs, responseRate: p.retrieval.rate });
  });
  // The rows the site ranks: one a provider, its newest. A provider's superseded rows are in the file and left out here.
  const ranked = new Set([...posted.providers.flatMap((p) => (p.agent && !added.includes(p.id) ? [p.id] : [])), ...added.map(idIn)]);
  const resolved = (of: (row: string) => boolean) =>
    t.gaps.flatMap((g) => {
      const ci = pair(g.ci);
      return of(g.provider) && g.resolved && g.difference !== null && ci ? [{ provider: providerOf(g.provider), reference: providerOf(g.reference), difference: g.difference, ci }] : [];
    });
  const gaps = resolved((row) => added.some((p) => idIn(p) === row));
  if (!rerun) return { id, rows, ...(gaps.length ? { gaps } : {}) };
  if (leader && !ranked.has(leader)) throw new Error(`${where}: the gaps are measured against ${leader}, an earlier run the site no longer ranks.`);
  const tiers = Object.fromEntries(t.providers.filter((p) => ranked.has(p.provider)).map((p) => [providerOf(p.provider), p.tier]));
  return { id, rows, ...(gaps.length ? { gaps } : {}), standing: { tiers, gaps: resolved((row) => ranked.has(row)) } };
}

const isProbe = (file: unknown): boolean => typeof file === "object" && file !== null && "probe" in file;
function reportRows(id: string, file: unknown, added: readonly string[], where: string, rowIds: Readonly<Record<string, string>> = {}): AddonTrack {
  if (isMeasured(file)) return measuredRows(id, file, added, where, rowIds);
  if (id === "scrape") return { id, rows: [unmarked(laterScrape(typeof file === "object" && file !== null && "lanes" in file ? addonRunSchema.parse(file) : rerunSchema.parse(file)))] };
  if (isProbe(file)) return probeRows(id, probeSchema.parse(file));
  return { id, rows: trackSchema.parse(file).providers.filter((p) => p.status === "ranked").map((p) => unmarked(taskRow(p))) };
}

const meta = z.object({ addsTo: z.string(), campaign: z.string(), date: z.string(), note: z.string(), providers: addonSchema.shape.providers, tracks: z.record(z.string(), z.string()), sources: z.array(z.string()).default([]), notes: z.record(z.string(), z.array(z.string())).default({}), rowIds: z.record(z.string(), z.string()).default({}) });
/** What a folder of separate-run files may say about itself. Only a provider the site has no name for needs it. */
const separateMeta = z.strictObject({ providers: addonSchema.shape.providers });

/** A folder of provider-track files that each carry `separateRun`. The files say everything, so it needs no addon.json. */
function separateFolder(dir: string, source: string, named: z.infer<typeof separateMeta>["providers"]): Addon {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "addon.json").sort();
  const probes = files.map((f) => {
    const at = join(dir, f);
    const probe = probeSchema.parse(JSON.parse(readFileSync(at, "utf8")));
    if (!probe.separateRun) throw new Error(`${at} has no separateRun, so its rows can't be told from the ranked ones. Add it, or describe the folder in an addon.json.`);
    if (f !== `${probe.probe}.json`) throw new Error(`${at} holds the ${probe.probe} track. Name it ${probe.probe}.json.`);
    return { ...probe, separateRun: probe.separateRun };
  });
  const [newest] = [...probes].sort((a, b) => b.separateRun.date.localeCompare(a.separateRun.date));
  if (!newest) throw new Error(`${dir} holds no track files.`);
  const known = new Map(named.map((p) => [p.id, p.name]));
  const ids = [...new Set(probes.flatMap((p) => p.providers.map((x) => x.provider)))].sort();
  return addonSchema.parse({
    format: 1,
    addsTo: "v3",
    campaign: newest.campaign,
    date: newest.separateRun.date,
    note: "Each row says how its run differs, in separateRun.",
    providers: ids.map((id) => ({ id, name: known.get(id) ?? nameOf(id, dir) })),
    tracks: probes.map((p) => probeRows(p.probe, p)),
    sources: [source],
  });
}

/**
 * A provider's separate runs on one track are told apart by run id and put in order by date, and every run after the
 * first has to say what changed since the one before. Otherwise a reader would take two scores for one measurement.
 */
function checkRuns(addons: readonly [string, Addon][]): void {
  const runs = addons.flatMap(([, a]) => a.tracks.flatMap((t) => t.rows.flatMap((r) => (r.separateRun ? [{ at: `${r.provider} on ${t.id}`, ...r.separateRun }] : []))));
  for (const [at, list] of Map.groupBy(runs, (r) => r.at)) {
    if (new Set(list.map((r) => r.campaign)).size < list.length) throw new Error(`${at} has two separate runs with the same campaign id, ${list[0]?.campaign}.`);
    const [, ...later] = [...list].sort((a, b) => a.date.localeCompare(b.date) || a.campaign.localeCompare(b.campaign));
    for (const r of later) if (!r.changed) throw new Error(`${at}: run ${r.campaign} follows an earlier one. Add "changed" to its separateRun, one sentence on what changed since.`);
  }
}

/**
 * Every folder in src/data/addons/, as [file name, add-on]. A folder with an addon.json that names its tracks is one
 * add-on. Any other folder holds separate runs: its own track files, or a folder of them for each run. See
 * src/data/campaigns/README.md.
 */
export function readAddons(root: string): [string, Addon][] {
  if (!existsSync(root)) return [];
  refuseQuickFolder(root, "site/src/data/addons");
  const foldersIn = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
  const aboutOf = (dir: string): unknown => (existsSync(join(dir, "addon.json")) ? read(join(dir, "addon.json")) : { providers: [] });
  const addons = foldersIn(root).flatMap((folder): [string, Addon][] => {
    const dir = join(root, folder);
    const source = `site/src/data/addons/${folder}`;
    const about = aboutOf(dir);
    if (typeof about === "object" && about !== null && "tracks" in about) {
      const { tracks, sources, notes, rowIds, ...rest } = meta.parse(about);
      const stray = Object.keys(notes).find((id) => !(id in tracks));
      if (stray) throw new Error(`${source}/addon.json has notes for ${stray}, a track it does not add.`);
      const noted = (t: AddonTrack): AddonTrack => (notes[t.id]?.length ? { ...t, notes: [...(t.notes ?? []), ...(notes[t.id] ?? [])] } : t);
      const added = rest.providers.map((p) => p.id);
      return [[`addon-${folder}`, addonSchema.parse({ format: 1, ...rest, tracks: Object.entries(tracks).map(([id, file]) => noted(reportRows(id, read(join(dir, file)), added, `${source}/${file}`, rowIds))), sources: [source, ...sources] })]];
    }
    const named = separateMeta.parse(about).providers;
    const runs = foldersIn(dir);
    const own = readdirSync(dir).some((f) => f.endsWith(".json") && f !== "addon.json");
    return [
      ...(own || !runs.length ? [[`addon-${folder}`, separateFolder(dir, source, named)] as [string, Addon]] : []),
      ...runs.map((run): [string, Addon] => [`addon-${folder}-${run}`, separateFolder(join(dir, run), `${source}/${run}`, [...named, ...separateMeta.parse(aboutOf(join(dir, run))).providers])]),
    ];
  });
  checkRuns(addons);
  return addons;
}
