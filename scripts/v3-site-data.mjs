// Builds site/src/data/v3.json for the /v3 page from one v3 run directory.
// Usage: node scripts/v3-site-data.mjs results/wb-v3-<campaign>-<pilot|core>
//   (run `npm run v3 -- report --campaign <id> --phase <pilot|core>` first; this script is offline and reads only files)
//
// The report summary is copied unchanged under `summary`. Everything else the page shows comes from files the
// campaign froze or wrote: the run manifest, its windows and oracle logs, the campaign's freeze manifest and task
// files, the settings matrix, and the v2 core task file for the v2 comparison. Providers not run or not ranked
// come from the summary itself (its `notRun` and `notRanked`). The script fails rather than guess when an input is missing or disagrees with another.
//
// Before writing anything it checks that the inputs describe one run of one frozen design: the frozen task files
// match the freeze manifest's SHA-256, the core the run used matches controls-verdict.json, the summary's task,
// eligible and exclusion counts match those tasks and the run's windows, every eligible task has a final-window row
// in results.jsonl for every fully scored provider, v3-rows.json holds exactly the final-window attempts and raw calls
// results.jsonl and raw.jsonl recorded, the summary is what v3-rows.json gives, and oracle.jsonl covers every window
// the way its close record says. Any mismatch exits 1 with one line naming it, and site/src/data/v3.json is left as
// it was.
//
// The scores are recomputed with the report's own code: v3-rows.json is parsed with measure/v3.ts v3RowsSchema and
// passed to summarizeV3 and measure/v3-fair.ts summarizeFairness. A rerun passed after the run dir must pass all of
// these checks on its own, and must come from a campaign derived from this one, on the core this run ran.
//
// `--check <run dir>` runs every check on one run and writes nothing; a rerun passed after the run dir goes through it.
//
// `--addon <run dir> <provider>` adds a provider the run never scored, from a later add-on campaign derived from this
// one on the same core (src/v3 freeze --from <campaign> --inputs v3.3). Its row sits beside the posted rows, marked
// as a later run with its own dates; nothing in the posted rows or their scores changes. Repeatable.
//
// A run graded through another model backend than the posted campaigns' (manifest `modelBackend`) is refused unless
// its manifest records a passing fidelity gate (`fidelity.pass`), whichever role it has here.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarizeV3, v3RowsSchema } from '../measure/v3.ts';
import { quickCheckReason, QUICK_NOTICE } from '../src/quick/label.ts';

const args = process.argv.slice(2);
const checkOnly = args[0] === '--check';
if (checkOnly) args.shift();
const addonArgs = [];
for (let i = args.indexOf('--addon'); i !== -1; i = args.indexOf('--addon')) {
  const [, addonDir, addonProvider] = args.splice(i, 3);
  if (!addonDir || !addonProvider) {
    process.stderr.write('--addon needs a run dir and a provider\n');
    process.exit(2);
  }
  addonArgs.push({ dir: addonDir, provider: addonProvider });
}
const [dir, rerunDir, rerunProvider] = args;
if (!dir || (checkOnly && (rerunDir || addonArgs.length))) {
  process.stderr.write('usage: node scripts/v3-site-data.mjs [--check] results/wb-v3-<campaign>-<pilot|core> [<rerun dir> <provider>] [--addon <run dir> <provider>]...\n');
  process.exit(2);
}
const OUT = 'site/src/data/v3.json';
const CAMPAIGN_DIR = 'results/campaign-v3';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const readText = (path) => readFile(path, 'utf8');
const readJson = async (path) => JSON.parse(await readText(path));
const readJsonl = async (path) => (await readText(path)).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
class InputError extends Error {}
const fail = (message) => {
  throw new InputError(message);
};
process.on('uncaughtException', (e) => {
  // An inconsistent input is a refusal, not a crash: one line naming the mismatch, no stack, and nothing written.
  process.stderr.write(`v3-site-data: refusing to write ${OUT}: ${e instanceof InputError ? e.message : (e?.stack ?? e)}\n`);
  process.exit(1);
});

// The public export redacts withheld providers from some frozen inputs and lists each in results/campaign-v3/
// redacted-inputs.json: the hash of the frozen bytes it checked against their pin before redacting, and the hash of the
// bytes it published. A pin holds when the bytes match it, or when that list names exactly this redaction of the
// pinned bytes. The private tree has no such list, so every pin there is strict.
const REDACTED = 'results/campaign-v3/redacted-inputs.json';
const redactions = await readJson(REDACTED).catch((e) => (e.code === 'ENOENT' ? [] : fail(`${REDACTED} is unreadable (${e.message})`)));
const holdsPin = (path, text, pin) => sha256(text) === pin || redactions.some((r) => r.path === path && r.frozenSha256 === pin && r.publicSha256 === sha256(text));

// A quick check (`npm run quick`) is a diagnostic. No folder of one is ever read into site data.
for (const input of args) {
  const why = quickCheckReason(input);
  if (why) fail(`${why}. ${QUICK_NOTICE}`);
}

const manifestText = await readText(join(dir, 'manifest.json'));
const manifest = JSON.parse(manifestText);
const summaryText = await readText(join(dir, 'report', 'summary-v3.json'));
const summary = JSON.parse(summaryText);
// Withheld from the public site, as ops/public-export.mjs does: no row of any kind names it.
const WITHHELD = ['parallel'];
summary.notRun = (summary.notRun ?? []).filter((n) => !WITHHELD.includes(n.provider));
if (summary.fairness) summary.fairness.entries = summary.fairness.entries.filter((e) => !WITHHELD.includes(e.provider));
if (manifest.profile !== 'v3') fail(`${dir} is not a v3 run (profile ${manifest.profile})`);
if (manifest.phase !== 'pilot' && manifest.phase !== 'core') fail(`unknown phase ${manifest.phase}`);
if (summary.campaign !== manifest.campaign) fail(`summary is for campaign ${summary.campaign}, manifest for ${manifest.campaign}`);
if (basename(dir) !== manifest.runId) fail(`directory ${basename(dir)} does not match runId ${manifest.runId}`);
// The posted campaigns reached the model through the upstream OpenAI-compatible proxy and record no backend.
const UPSTREAM_MODEL_BACKEND = 'openai-compatible-proxy';
const fidelityProblem = (m) => (m.modelBackend === undefined || m.modelBackend === UPSTREAM_MODEL_BACKEND ? null : m.fidelity?.pass === true && m.fidelity?.modelBackend === m.modelBackend ? null : `${m.runId} was graded through ${m.modelBackend} without a passing fidelity gate in its manifest`);
if (manifest.phase === 'core' && fidelityProblem(manifest)) fail(fidelityProblem(manifest));

// The campaign's frozen design: core and pilot task sets, and the hashes of the inputs it froze.
const freezeDir = join(CAMPAIGN_DIR, manifest.campaign);
const freezeText = await readText(join(freezeDir, 'freeze-manifest.json'));
const freeze = JSON.parse(freezeText);
if (sha256(freezeText) !== manifest.freezeManifestSha256) fail(`${freezeDir}/freeze-manifest.json does not match the run manifest's freezeManifestSha256`);
// The task files must be the bytes the freeze hashed: same count is not enough, a changed instruction or field is a
// different benchmark.
const frozenTasks = async (set) => {
  const path = join(freezeDir, freeze[set].file);
  const text = await readText(path);
  if (sha256(text) !== freeze[set].sha256) fail(`${path} does not match the freeze manifest's ${set} sha256; the frozen tasks changed`);
  const tasks = JSON.parse(text);
  if (tasks.length !== freeze[set].tasks) fail(`${path} has ${tasks.length} tasks, the freeze manifest says ${freeze[set].tasks}`);
  return tasks;
};
const coreTasks = await frozenTasks('core');
const pilotTasks = await frozenTasks('pilot');

// The tasks this run actually ran. The pilot runs the frozen pilot set. The core runs the core the controls allowed
// (src/v3/phases.ts allowedCore): the frozen core, or, when the first controls round failed a gate, the preregistered
// repair of it (round-0 drops out, same-seed replacements in), named and hashed in controls-verdict.json.
const controlsCore = async () => {
  const verdictPath = join(freezeDir, 'controls-verdict.json');
  const verdict = await readJson(verdictPath);
  if (verdict.final?.kind !== 'providers-may-run') fail(`${verdictPath} does not allow provider calls (${verdict.final?.kind})`);
  const path = join(freezeDir, verdict.coreFile);
  const text = await readText(path);
  if (sha256(text) !== verdict.coreSha256) fail(`${path} does not match controls-verdict.json's coreSha256; the controlled core changed`);
  const tasks = JSON.parse(text);
  const ids = new Set(tasks.map((t) => t.task.id));
  let repair = null;
  if (verdict.coreFile === freeze.core.file) {
    if (verdict.rounds.length !== 1) fail(`${verdictPath} has ${verdict.rounds.length} rounds but no repaired core`);
  } else {
    const first = verdict.rounds[0]?.decision;
    if (verdict.rounds.length !== 2 || first?.kind !== 'repair') fail(`${verdictPath} names ${verdict.coreFile} without a round-0 repair decision`);
    const dropped = new Set(first.drops.map((d) => d.taskId));
    const kept = coreTasks.filter((t) => !dropped.has(t.task.id));
    if (![...dropped].every((id) => coreTasks.some((t) => t.task.id === id) && !ids.has(id))) fail(`${path} keeps a task the repair dropped, or drops one the frozen core never had`);
    if (!kept.every((t) => ids.has(t.task.id))) fail(`${path} lost a frozen core task the repair did not drop`);
    if (tasks.length !== freeze.core.tasks) fail(`${path} has ${tasks.length} tasks, the frozen core ${freeze.core.tasks}`);
    repair = { dropped: first.drops.map((d) => ({ taskId: d.taskId, reason: d.reason })), replaced: tasks.length - kept.length };
  }
  if (!verdict.final.core.every((id) => ids.has(id))) fail(`controls-verdict.json allows a task that is not in ${verdict.coreFile}`);
  const allowed = new Set(verdict.final.core);
  return { tasks: tasks.filter((t) => allowed.has(t.task.id)), file: verdict.coreFile, repair };
};
const ranCore = manifest.phase === 'core' ? await controlsCore() : { tasks: coreTasks, file: freeze.core.file, repair: null };
// The page prints the freeze's per-source and per-label counts as the core, so the core that ran must keep them.
const countBy = (tasks, key) => Object.fromEntries([...new Set(tasks.map(key))].sort().map((k) => [k, tasks.filter((t) => key(t) === k).length]));
const sameCounts = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).filter(([, n]) => n > 0).sort());
// v3.1: the controls may admit a subset of the frozen core (a task with no valid control result leaves it), so the
// page prints the counts of the core that ran.
const ranCounts = { tasks: ranCore.tasks.length, byLabel: countBy(ranCore.tasks, (t) => t.label), bySource: countBy(ranCore.tasks, (t) => t.source) };

// The matrix the campaign froze, picked the way src/v3/matrix.ts matrixOf picks it.
const matrixPath = ['settings-matrix-v3.2.json', 'settings-matrix.json'].map((f) => join(CAMPAIGN_DIR, f)).find((p) => p in freeze.inputs) ?? fail(`campaign ${manifest.campaign} froze no settings matrix`);
const matrixText = await readText(matrixPath);
if (!holdsPin(matrixPath, matrixText, freeze.inputs[matrixPath])) fail(`${matrixPath} changed since campaign ${manifest.campaign} froze`);
const matrix = JSON.parse(matrixText);

// Display names: the site's v2 provider labels, by id.
const v2Results = await readJson('site/src/data/results.json');
const names = new Map(v2Results.tracks.flatMap((t) => t.providers.map((p) => [p.id, p.label])));
// Providers v2 never tested have no v2 label.
for (const [id, label] of [['exa', 'Exa'], ['tavily', 'Tavily'], ['brightdata', 'Bright Data'], ['perplexity', 'Perplexity']]) if (!names.has(id)) names.set(id, label);
const nameOf = (id) => names.get(id) ?? fail(`no display name for provider ${id}`);

// Providers the report left out of every score: not run (the frozen worksheet's verdict, carried by the summary)
// and not ranked (a billing stop the report detected in the run's own calls). Both lists come from the summary.
if (summary.phase !== manifest.phase) fail(`summary phase ${summary.phase} does not match manifest phase ${manifest.phase}; rerun the report`);
if (!Array.isArray(summary.notRun) || !Array.isArray(summary.notRanked)) fail('summary has no notRun or notRanked list; rerun the report');
const ran = [...summary.providers.complete, ...summary.providers.incomplete.map((p) => p.provider)];
const notRankedIds = summary.notRanked.map((n) => n.provider);
const notRunIds = summary.notRun.map((n) => n.provider);
for (const id of [...notRankedIds, ...notRunIds]) if (ran.includes(id)) fail(`${id} is listed as not ranked or not run but has scores`);
const matrixRow = new Map(matrix.providers.map(({ provider, ...row }) => [provider, row]));
const run = ran.map((id) => ({ id, name: nameOf(id), status: 'run', settings: matrixRow.get(id) ?? fail(`settings matrix has no row for ${id}`) }));
// v3.1's recommended lane: each provider's documented config, as the campaign froze it (sha256 in freeze inputs).
const recommended = [];
for (const id of ran) {
  const path = `providers/v3-recommended/${id}.json`;
  if (!(path in (freeze.inputs ?? {}))) continue;
  const text = await readText(path);
  if (!holdsPin(path, text, freeze.inputs[path])) fail(`${path} changed since campaign ${manifest.campaign} froze`);
  const row = JSON.parse(text);
  const lane = (summary.fairness?.lanes ?? []).find((l) => l.lane === 'recommended');
  recommended.push({ provider: id, request: row.request, why: row.why, ran: Boolean(lane?.raw.some((x) => x.provider === id)) });
}
const notRanked = notRankedIds.map((id) => ({ id, name: nameOf(id), status: 'not-ranked' }));
const addonIds = addonArgs.map((a) => a.provider);
const notRun = notRunIds.filter((id) => !addonIds.includes(id)).map((id) => ({ id, name: nameOf(id), status: 'not-run' }));

// Sources, from the frozen core: tasks, operators, labels, the fields asked for and one example page.
const oracle = await readJsonl(join(dir, 'oracle.jsonl'));
const keyHosts = new Map();
for (const o of oracle) {
  if (o.kind !== 'oracle-fetch') continue;
  const source = o.taskId.split('/')[0];
  for (const r of o.requests ?? []) {
    const set = keyHosts.get(source) ?? new Set();
    set.add(new URL(r.request.url).host);
    keyHosts.set(source, set);
  }
}
const sourceIds = [...new Set(ranCore.tasks.map((t) => t.source))];
const sources = sourceIds.map((source) => {
  const tasks = ranCore.tasks.filter((t) => t.source === source);
  const fields = [];
  for (const t of tasks) for (const f of t.task.fields) if (!fields.some((x) => x.name === f.name)) fields.push({ name: f.name, kind: f.kind });
  const labels = { static: 0, js: 0, protected: 0 };
  for (const t of tasks) labels[t.label] += 1;
  return {
    source,
    coreTasks: tasks.length,
    pilotTasks: pilotTasks.filter((t) => t.source === source).length,
    operators: new Set(tasks.map((t) => t.operator)).size,
    labels,
    fields,
    examplePage: tasks[0].task.pageUrl,
    keyHosts: [...(keyHosts.get(source) ?? [])].sort(),
  };
});

// The run itself: when its windows ran, how many live key fetches and reference renders it made.
const windows = await readJsonl(join(dir, 'windows.jsonl'));
const closes = windows.filter((w) => w.kind === 'window-close');
const times = windows.map((w) => w.at).sort();
// Sessions: stretches of windows with no pause longer than an hour between events (a run stopped and resumed
// shows as two sessions). `tasks` counts the distinct tasks whose provider windows opened in the session (a retried
// window counts once).
const SESSION_GAP_MS = 60 * 60 * 1000;
const sessions = [];
for (const w of [...windows].sort((x, y) => x.at.localeCompare(y.at))) {
  const last = sessions.at(-1);
  if (!last || Date.parse(w.at) - Date.parse(last.to) > SESSION_GAP_MS) sessions.push({ from: w.at, to: w.at, taskIds: new Set() });
  const cur = sessions.at(-1);
  cur.to = w.at;
  if (w.kind === 'window-open' && w.subject === 'providers') cur.taskIds.add(w.taskId);
}
const sessionTasks = sessions.reduce((n, x) => n + x.taskIds.size, 0);
if (sessionTasks !== new Set(windows.filter((w) => w.subject === 'providers').map((w) => w.taskId)).size) fail('a task opened provider windows in more than one session');
const calls = await readJsonl(join(dir, 'calls.jsonl'));
const models = [...new Set(calls.filter((c) => c.kind === 'model-dispatch').map((c) => c.model))];
if (models.length !== 1) fail(`expected one agent model, found ${models.join(', ') || 'none'}`);

// v2's scrape core, for the comparison: how many tasks of each kind and how many fields each asks for.
const v2Core = await readJson('results/campaign-v2/core-scrape.json');
const families = {};
for (const t of v2Core) families[t.family] = (families[t.family] ?? 0) + 1;

// ---------- Consistency: the summary, the frozen tasks, the windows, the results and the oracle log agree ----------
// The summary is copied unchanged, so before anything is written it must describe this run of these frozen tasks.

// The run's tasks are the phase's frozen task set, no more and no fewer.
const phaseTasks = manifest.phase === 'core' ? ranCore.tasks : pilotTasks;
const phaseIds = new Set(phaseTasks.map((t) => t.task.id));
const unitIds = manifest.units.filter((u) => u.subject === 'providers').map((u) => u.taskId);
if (unitIds.length !== phaseIds.size || !unitIds.every((id) => phaseIds.has(id)))
  fail(`the run manifest has ${unitIds.length} provider tasks, the ${manifest.phase} set the run used (${ranCore.file}) has ${phaseIds.size}, and they are not the same tasks`);
if (summary.frozenCore !== phaseIds.size) fail(`summary frozenCore is ${summary.frozenCore}, the ${manifest.phase} set the run used has ${phaseIds.size} tasks`);

// Each task's final window, the way the report reads it (src/v3/phases.ts windowOf): the last window opened for the
// task; one that never closed is window-interrupted, an oracle-deferred close is oracle-unavailable.
const windowTask = new Map();
const finalWindow = new Map();
for (const w of windows) {
  if (w.subject !== 'providers') fail(`windows.jsonl has a ${w.subject} window; a ${manifest.phase} run has provider windows only`);
  if (!phaseIds.has(w.taskId)) fail(`windows.jsonl has a window for ${w.taskId}, which is not in the ${manifest.phase} set the run used`);
  if (w.kind === 'window-open') {
    windowTask.set(w.windowId, w.taskId);
    finalWindow.set(w.taskId, { windowId: w.windowId, close: null });
  }
}
for (const w of closes) {
  if (windowTask.get(w.windowId) !== w.taskId) fail(`windows.jsonl closes window ${w.windowId} for ${w.taskId} without a matching open`);
  const last = finalWindow.get(w.taskId);
  if (last.windowId === w.windowId) last.close = w;
}
const statusOf = (taskId) => {
  const close = finalWindow.get(taskId)?.close;
  if (!close) return 'window-interrupted';
  if (close.status.kind === 'eligible') return 'eligible';
  if (close.status.kind === 'oracle-deferred') return 'oracle-unavailable';
  return close.status.exclusion;
};
const eligibleIds = [...phaseIds].filter((id) => statusOf(id) === 'eligible');
if (summary.eligible.tasks !== eligibleIds.length)
  fail(`summary has ${summary.eligible.tasks} eligible tasks, windows.jsonl closes ${eligibleIds.length} of the ${phaseIds.size} frozen tasks as eligible`);
for (const e of summary.exclusions.windows) {
  const n = [...phaseIds].filter((id) => statusOf(id) === e.category).length;
  if (e.total !== n) fail(`summary excludes ${e.total} tasks as ${e.category}, windows.jsonl gives ${n}`);
}
if (Math.abs(summary.gate85.eligibleShare - eligibleIds.length / phaseIds.size) > 1e-12) fail('summary gate85 eligible share disagrees with its own counts');
for (const h of summary.headline)
  if (h.allFields.tasks !== eligibleIds.length) fail(`summary scores ${h.provider} on ${h.allFields.tasks} tasks, the run has ${eligibleIds.length} eligible`);

// Every eligible task has a graded row, from its final window, for every provider the summary scores in full.
const results = await readJsonl(join(dir, 'results.jsonl'));
const graded = new Set(results.map((r) => `${r.provider}|${r.taskId}|${r.windowId}`));
for (const id of eligibleIds)
  for (const p of summary.providers.complete)
    if (!graded.has(`${p}|${id}|${finalWindow.get(id).windowId}`)) fail(`results.jsonl has no ${p} row for eligible task ${id} in its final window`);
for (const n of summary.notRanked)
  for (const id of n.finishedTaskIds) if (!phaseIds.has(id)) fail(`summary says ${n.provider} finished ${id}, which is not in the ${manifest.phase} set the run used`);

// The scores in the summary are the scores the run's own rows file gives. v3.1 rows carry lanes, raw checks and
// several agent seeds, so instead of rebuilding them here the rows file the report read (v3-rows.json) is parsed with
// measure/v3.ts v3RowsSchema and summarized again with the report's own code (summarizeV3 plus measure/v3-fair.ts
// summarizeFairness). Every number in the summary must come back identical.
const { summarizeFairness } = await import('../measure/v3-fair.ts');
const resummarize = async (runDir, text, frozen) => {
  const rows = v3RowsSchema.parse(await readJson(join(runDir, 'v3-rows.json')));
  // Each task's source, operator, platform and label are the frozen task's: a relabelled task moves label scores.
  const byId = new Map(frozen.map((t) => [t.task.id, t]));
  for (const t of rows.tasks) {
    const f = byId.get(t.taskId) ?? fail(`${runDir}/v3-rows.json has ${t.taskId}, which is not a frozen task of this run`);
    for (const [field, value] of [['source', f.source], ['operator', f.operator], ['platform', f.stack], ['label', f.label]])
      if (t[field] !== value) fail(`${runDir}/v3-rows.json has ${t.taskId} with ${field} ${t[field]}, the frozen task says ${value}`);
  }
  const fresh = { ...summarizeV3(rows), fairness: summarizeFairness(rows) };
  // Fields newer code adds as empty lists are not numbers the older summary could disagree with.
  if (Array.isArray(fresh.fairness.settingsNotes) && fresh.fairness.settingsNotes.length === 0 && !('settingsNotes' in JSON.parse(text).fairness)) delete fresh.fairness.settingsNotes;
  if (JSON.stringify(fresh) !== JSON.stringify(JSON.parse(text))) fail(`${runDir}/report/summary-v3.json is not what ${runDir}/v3-rows.json gives; rerun the report`);
  const ids = new Set(rows.tasks.map((t) => t.taskId));
  return { rows, ids };
};
const own = await resummarize(dir, summaryText, phaseTasks);
if (own.rows.campaign !== manifest.campaign) fail(`v3-rows.json is for campaign ${own.rows.campaign}`);
if (own.ids.size !== phaseIds.size || ![...phaseIds].every((id) => own.ids.has(id))) fail('v3-rows.json does not cover the tasks the run used');

// Resummarizing proves the summary matches v3-rows.json, not that v3-rows.json is the run. So the rows file is held to
// the run's own logs, the way src/v3/phases.ts buildRows reads them: each task's window status, and every attempt and
// raw call in each closed final window is the results.jsonl or raw.jsonl row recorded for it, field by field, with
// nothing added or missing.
const canonical = (value) =>
  Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}` : JSON.stringify(value ?? null);
const passes = (raw) => (raw?.kind === 'graded' ? { ...raw, fields: raw.fields.map((f) => ({ name: f.name, pass: f.pass })) } : raw);
const sameRows = (what, fromRows, fromLog) => {
  const a = fromRows.map(canonical).sort();
  const b = fromLog.map(canonical).sort();
  const i = a.findIndex((x, n) => x !== b[n]);
  if (a.length !== b.length || i !== -1) fail(`v3-rows.json ${what} are not the run's logs (${a.length} in the rows file, ${b.length} logged; first difference: ${(a[i] ?? b[i] ?? '').slice(0, 160)})`);
};
for (const t of own.rows.tasks) {
  const status = t.window.kind === 'eligible' ? 'eligible' : t.window.exclusion;
  if (status !== statusOf(t.taskId)) fail(`v3-rows.json has ${t.taskId} as ${status}, windows.jsonl as ${statusOf(t.taskId)}`);
  if (t.labelDrift !== (finalWindow.get(t.taskId)?.close?.labelDrift ?? false)) fail(`v3-rows.json label drift for ${t.taskId} disagrees with its window close`);
}
const closedFinal = new Map([...finalWindow].filter(([, w]) => w.close).map(([id, w]) => [id, w]));
const inFinal = (r) => closedFinal.get(r.taskId)?.windowId === r.windowId;
const frozenFields = new Map(phaseTasks.map((t) => [t.task.id, t.task.fields.map((f) => ({ name: f.name, kind: f.kind }))]));
const loggedAttempts = results.filter(inFinal).map((r) => {
  const lane = r.v3?.lane ?? 'default';
  const seed = r.v3?.seed ?? 1;
  const label = lane === 'recommended' ? `${r.provider}@recommended` : r.provider;
  const fields = frozenFields.get(r.taskId).map((f) => {
    const verdicts = (r.fields ?? []).filter((x) => x.name === f.name);
    if (verdicts.length !== 1 || typeof verdicts[0].pass !== 'boolean') fail(`results.jsonl ${r.provider} ${lane} row for ${r.taskId} has no single pass verdict for ${f.name}`);
    return { ...f, pass: verdicts[0].pass };
  });
  if ((r.fields ?? []).length !== fields.length) fail(`results.jsonl ${r.provider} ${lane} row for ${r.taskId} grades fields the frozen task does not ask for`);
  if (typeof r.success !== 'boolean') fail(`results.jsonl ${r.provider} ${lane} row for ${r.taskId} in window ${r.windowId} has no success verdict`);
  return { taskId: r.taskId, provider: r.provider, lane, seed, success: r.success, fields, staleContent: closedFinal.get(r.taskId).close.attempts.find((a) => a.provider === label && (a.seed ?? 1) === seed)?.staleContent ?? false, raw: passes(r.raw) };
});
sameRows('attempts', own.rows.attempts, loggedAttempts);
const loggedRaws = (await readJsonl(join(dir, 'raw.jsonl'))).filter(inFinal).map((r) => ({
  taskId: r.taskId,
  provider: r.provider,
  lane: r.lane,
  applicable: r.applicable,
  raw: passes(r.raw),
  call: r.call ? { ms: r.call.ms, status: r.call.status, errorClass: r.call.errorClass, billedUsd: r.call.billedUsd } : null,
}));
sameRows('raw calls', own.rows.raws ?? [], loggedRaws);

// A provider rerun in a derived campaign (src/v3 freeze --from) replaces that provider's row on the page, marked as a
// separate run. Usage: ... <run dir> <rerun dir> <provider>. The derived campaign must come from this one, cover the
// same eligible tasks and score only that provider.
let rerun = null;
if (rerunDir) {
  if (!rerunProvider) fail('a rerun directory needs the provider it reran');
  // The rerun is a run in its own right: its manifest, freeze, tasks, windows, oracle log, results and rows pass every
  // check above, run on it alone.
  const check = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--check', rerunDir], { encoding: 'utf8' });
  if (check.status !== 0) fail(`rerun ${rerunDir} fails the run checks: ${check.stderr.trim().replace(/^v3-site-data: refusing to write \S+: /, '')}`);
  const rManifest = await readJson(join(rerunDir, 'manifest.json'));
  const rSummaryText = await readText(join(rerunDir, 'report', 'summary-v3.json'));
  const rSummary = JSON.parse(rSummaryText);
  const rFreeze = await readJson(join(CAMPAIGN_DIR, rManifest.campaign, 'freeze-manifest.json'));
  if (rFreeze.derivedFrom?.campaign !== manifest.campaign) fail(`${rManifest.campaign} is not derived from ${manifest.campaign}`);
  if (rFreeze.derivedFrom.manifestSha256 !== manifest.freezeManifestSha256) fail(`${rManifest.campaign} pins a different freeze of ${manifest.campaign}`);
  // It reran the core this run ran: the controlled core it pins, and the same frozen tasks, byte for byte as JSON.
  if (rFreeze.derivedFrom.coreFile !== ranCore.file || rFreeze.derivedFrom.coreSha256 !== sha256(await readText(join(freezeDir, ranCore.file))))
    fail(`${rManifest.campaign} pins a core other than ${ranCore.file}`);
  const byId = (tasks) => canonical([...tasks].sort((a, b) => a.task.id.localeCompare(b.task.id)));
  if (byId(await readJson(join(CAMPAIGN_DIR, rManifest.campaign, rFreeze.core.file))) !== byId(ranCore.tasks)) fail(`${rManifest.campaign} froze different core tasks than the ${ranCore.file} core this run ran`);
  const r = await resummarize(rerunDir, rSummaryText, ranCore.tasks);
  if (JSON.stringify(rSummary.providers) !== JSON.stringify({ complete: [rerunProvider], incomplete: [] })) fail(`${rerunDir} scores more than ${rerunProvider}`);
  if (rSummary.eligible.tasks !== summary.eligible.tasks || r.ids.size !== own.ids.size || ![...own.ids].every((id) => r.ids.has(id))) fail(`${rerunDir} does not cover the same tasks`);
  if (!summary.providers.complete.includes(rerunProvider)) fail(`${rerunProvider} has no row in ${dir} to replace`);
  const rWindows = (await readJsonl(join(rerunDir, 'windows.jsonl'))).map((w) => w.at).sort();
  const entry = rSummary.fairness.entries.find((e) => e.provider === rerunProvider && e.lane === 'default') ?? fail('rerun has no default-lane entry');
  const laneRow = (mode) => {
    const row = rSummary.fairness.lanes.find((l) => l.lane === 'default')?.[mode].find((x) => x.provider === rerunProvider) ?? fail(`rerun has no default-lane ${mode} row`);
    const { tier, gap, ...rest } = row;
    return rest;
  };
  rerun = {
    provider: rerunProvider,
    campaign: rManifest.campaign,
    runId: rManifest.runId,
    firstWindowAt: rWindows[0],
    lastWindowAt: rWindows.at(-1),
    notes: rSummary.fairness.settingsNotes ?? [],
    entry,
    raw: laneRow('raw'),
    agent: laneRow('agent'),
    headline: rSummary.headline.find((h) => h.provider === rerunProvider),
  };
  // The first run's rows for that provider leave the rows file, and every score is summarized again without them, so
  // no tier, gap, spread or interval on the page mixes the first run with the rerun.
  const keep = (list) => list.filter((x) => x.provider !== rerunProvider);
  const without = v3RowsSchema.parse({ ...own.rows, attempts: keep(own.rows.attempts), raws: keep(own.rows.raws), spend: keep(own.rows.spend), roster: keep(own.rows.roster) });
  const shownNotRun = summary.notRun;
  Object.assign(summary, summarizeV3(without), { fairness: summarizeFairness(without), notRun: shownNotRun });
}

// A provider added by a later add-on campaign: checked as a run of its own, derived from this campaign on the core this
// run ran, scoring only that provider, which this run never scored. Its rows stay out of every posted score.
const addons = [];
for (const a of addonArgs) {
  const check = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--check', a.dir], { encoding: 'utf8' });
  if (check.status !== 0) fail(`add-on ${a.dir} fails the run checks: ${check.stderr.trim().replace(/^v3-site-data: refusing to write \S+: /, '')}`);
  const aManifest = await readJson(join(a.dir, 'manifest.json'));
  if (aManifest.phase !== 'core') fail(`add-on ${a.dir} is not a core run`);
  if (fidelityProblem(aManifest)) fail(fidelityProblem(aManifest));
  const aSummaryText = await readText(join(a.dir, 'report', 'summary-v3.json'));
  const aSummary = JSON.parse(aSummaryText);
  const aFreeze = await readJson(join(CAMPAIGN_DIR, aManifest.campaign, 'freeze-manifest.json'));
  if (aFreeze.derivedFrom?.campaign !== manifest.campaign || aFreeze.derivedFrom.manifestSha256 !== manifest.freezeManifestSha256) fail(`add-on ${aManifest.campaign} is not derived from this freeze of ${manifest.campaign}`);
  if (aFreeze.derivedFrom.coreFile !== ranCore.file || aFreeze.derivedFrom.coreSha256 !== sha256(await readText(join(freezeDir, ranCore.file)))) fail(`add-on ${aManifest.campaign} pins a core other than ${ranCore.file}`);
  const byId = (tasks) => canonical([...tasks].sort((x, y) => x.task.id.localeCompare(y.task.id)));
  if (byId(await readJson(join(CAMPAIGN_DIR, aManifest.campaign, aFreeze.core.file))) !== byId(ranCore.tasks)) fail(`add-on ${aManifest.campaign} froze different core tasks`);
  await resummarize(a.dir, aSummaryText, ranCore.tasks);
  if (JSON.stringify(aSummary.providers) !== JSON.stringify({ complete: [a.provider], incomplete: [] })) fail(`add-on ${a.dir} does not score exactly ${a.provider}`);
  if (summary.providers.complete.includes(a.provider) || summary.providers.incomplete.some((x) => x.provider === a.provider)) fail(`${a.provider} already has a posted row; use a rerun`);
  const aWindows = (await readJsonl(join(a.dir, 'windows.jsonl'))).map((w) => w.at).sort();
  const lanes = (aSummary.fairness?.lanes ?? []).map((l) => {
    const strip = (row) => {
      if (!row) return null;
      const { tier, gap, ...rest } = row;
      return rest;
    };
    return { lane: l.lane, raw: strip(l.raw.find((x) => x.provider === a.provider)), agent: strip(l.agent.find((x) => x.provider === a.provider)) };
  });
  // The add-on's settings row comes from the matrix its own campaign froze, which may be newer than this run's.
  const aMatrixPath = ['settings-matrix-v3.2.json', 'settings-matrix.json'].map((f) => join(CAMPAIGN_DIR, f)).find((p) => p in aFreeze.inputs) ?? fail(`add-on campaign ${aManifest.campaign} froze no settings matrix`);
  const aMatrixText = await readText(aMatrixPath);
  if (!holdsPin(aMatrixPath, aMatrixText, aFreeze.inputs[aMatrixPath])) fail(`${aMatrixPath} changed since add-on campaign ${aManifest.campaign} froze`);
  const { provider: _p, ...aSettings } = JSON.parse(aMatrixText).providers.find((r) => r.provider === a.provider) ?? fail(`add-on campaign ${aManifest.campaign}'s settings matrix has no row for ${a.provider}`);
  addons.push({
    provider: a.provider,
    settings: aSettings,
    campaign: aManifest.campaign,
    runId: aManifest.runId,
    firstWindowAt: aWindows[0],
    lastWindowAt: aWindows.at(-1),
    modelBackend: aManifest.modelBackend ?? UPSTREAM_MODEL_BACKEND,
    fidelity: aManifest.fidelity ?? null,
    eligibleTasks: aSummary.eligible.tasks,
    notes: aSummary.fairness?.settingsNotes ?? [],
    // The same shape as `rerun` (site/src/lib/v3.ts rerunSchema): the default-lane entry and scores, without tier or gap.
    entry: (aSummary.fairness?.entries ?? []).find((e) => e.provider === a.provider && e.lane === 'default') ?? fail(`add-on ${a.dir} has no default-lane entry`),
    raw: lanes.find((l) => l.lane === 'default')?.raw ?? fail(`add-on ${a.dir} has no default-lane raw row`),
    agent: lanes.find((l) => l.lane === 'default')?.agent ?? fail(`add-on ${a.dir} has no default-lane agent row`),
    entries: (aSummary.fairness?.entries ?? []).filter((e) => e.provider === a.provider),
    lanes,
    headline: aSummary.headline.find((h) => h.provider === a.provider),
    recommended: await (async () => {
      const path = `providers/v3-recommended/${a.provider}.json`;
      if (!(path in (aFreeze.inputs ?? {}))) return null;
      const text = await readText(path);
      if (!holdsPin(path, text, aFreeze.inputs[path])) fail(`${path} changed since campaign ${aManifest.campaign} froze`);
      const row = JSON.parse(text);
      return { request: row.request, why: row.why, ran: lanes.some((l) => l.lane === 'recommended' && l.raw !== null) };
    })(),
  });
}

// The oracle log covers every window: each window has its key fetches, and each closed window's fetch list matches
// the log line for line (ok fetches by phase and key hash, failed fetches by phase, skips by count).
const oracleBy = new Map();
for (const o of oracle) {
  if (windowTask.get(o.windowId) !== o.taskId) fail(`oracle.jsonl has a ${o.kind} for window ${o.windowId} (${o.taskId}) that windows.jsonl does not open`);
  oracleBy.set(o.windowId, [...(oracleBy.get(o.windowId) ?? []), o]);
}
const tally = (items) => {
  const m = new Map();
  for (const k of items) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m].sort(([a], [b]) => a.localeCompare(b)).join(';');
};
for (const [windowId, taskId] of windowTask) {
  const log = oracleBy.get(windowId) ?? [];
  if (!log.some((o) => o.kind === 'oracle-fetch')) fail(`oracle.jsonl has no key fetch for window ${windowId} (${taskId})`);
}
for (const w of closes) {
  const log = oracleBy.get(w.windowId) ?? [];
  const okClose = tally(w.oracle.fetches.filter((f) => f.kind === 'ok').map((f) => `${f.phase}:${f.keySha256}`));
  const okLog = tally(log.filter((o) => o.kind === 'oracle-fetch' && o.outcome === 'ok').map((o) => `${o.phase}:${o.keySha256}`));
  if (okClose !== okLog) fail(`oracle.jsonl key fetches for window ${w.windowId} (${w.taskId}) do not match the window's close record`);
  for (const f of w.oracle.fetches.filter((x) => x.kind !== 'ok'))
    if (!log.some((o) => o.kind === 'oracle-fetch' && o.outcome !== 'ok' && o.phase === f.phase)) fail(`oracle.jsonl has no failed ${f.phase} fetch for window ${w.windowId} (${w.taskId})`);
  const skipped = log.filter((o) => o.kind === 'oracle-skipped').length;
  if (skipped !== w.oracle.skipped) fail(`oracle.jsonl has ${skipped} skipped fetches for window ${w.windowId} (${w.taskId}), its close record says ${w.oracle.skipped}`);
}

if (checkOnly) {
  console.log(JSON.stringify({ checked: dir, campaign: manifest.campaign }));
  process.exit(0);
}

const out = {
  formatVersion: 1,
  campaign: manifest.campaign,
  phase: manifest.phase,
  runId: manifest.runId,
  seed: manifest.seed,
  inputs: {
    summarySha256: sha256(summaryText),
    manifestSha256: sha256(manifestText),
    freezeManifestSha256: manifest.freezeManifestSha256,
    settingsMatrixSha256: sha256(matrixText),
  },
  run: {
    firstWindowAt: times[0],
    lastWindowAt: times.at(-1),
    sessions: sessions.map(({ from, to, taskIds }) => ({ from, to, tasks: taskIds.size })),
    windows: { providers: closes.filter((w) => w.subject === 'providers').length, controls: closes.filter((w) => w.subject !== 'providers').length },
    oracleFetches: oracle.filter((o) => o.kind === 'oracle-fetch' && o.outcome === 'ok').length,
    referenceRenders: closes.reduce((n, w) => n + (w.references ?? []).length, 0),
  },
  limits: { taskDeadlineMs: manifest.limits.taskDeadlineMs, providerCalls: manifest.limits.providerCalls, modelTurns: manifest.limits.modelTurns, readingBudgetBytes: manifest.limits.readingBudgetBytes },
  model: models[0],
  design: {
    frozenAt: freeze.frozenAt,
    frozenTasks: freeze.core.tasks,
    fieldsPerTask: [...new Set(ranCore.tasks.map((t) => t.task.fields.length))].sort(),
    core: ranCounts,
    coreFile: ranCore.file,
    controlsRepair: ranCore.repair,
    pilot: { tasks: freeze.pilot.tasks, byLabel: freeze.pilot.byLabel, bySource: freeze.pilot.bySource },
    sources,
  },
  v2: { tasks: v2Core.length, families, fieldsPerTask: [...new Set(v2Core.map((t) => t.expected.length))].sort(), sites: new Set(v2Core.map((t) => t.site)).size },
  settingsRule: matrix.rule,
  providers: [...run, ...addons.map((a) => ({ id: a.provider, name: nameOf(a.provider), status: 'run-later', settings: a.settings })), ...notRanked, ...notRun],
  summary,
  rerun,
  ...(addons.length ? { addons } : {}),
  recommended,
};
await writeFile(OUT, `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify({ from: dir, phase: out.phase, campaign: out.campaign, summarySha256: out.inputs.summarySha256, to: OUT }));
