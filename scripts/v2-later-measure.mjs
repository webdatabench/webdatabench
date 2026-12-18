// Measures one later Spider run on a v2 track (scrape or search), graded on the keys of its own window, and adds it as a
// row beside every row already in the base build. This is the build every later run uses from 2026-12 on; the earlier
// builds (v2-spider-measure.mjs, v2-spider-scrape-measure.mjs) stay as they were, so their published numbers
// reproduce.
//
// The rule (docs/MEASURE-v2.md, "A later run is graded on the keys of its own window"): the run's row is ranked on the
// window, a task passing when the answer matches the opening or the closing key (measure/window-keys.ts). Every row
// also carries its grade on the keys frozen on 2026-10-19, and the report and the site show that number beside it.
// Posted rows are untouched, and the build stops if any of their numbers move.
//
//   node --experimental-strip-types scripts/v2-later-measure.mjs --track search --campaign <id> --controls
//   node --experimental-strip-types scripts/v2-later-measure.mjs --track search --campaign <id>            replay, report
//   node --experimental-strip-types scripts/v2-later-measure.mjs --track search --campaign <id> --report   offline
//   ... --base <build>   the build to add to (default measure-v2-spider-scrape, the newest published v2 build)
//
// Inputs, all written before or during the run: results/<campaign>/keys-open.json and keys-close.json
// (scripts/window-keys.mjs), results/wb-v2-core-<track>-spider-<campaign>/ and
// results/wb-v2-controls-<track>-none-cli-<campaign>/ (scripts/v2-spider.mjs with WDB_KEY_CAMPAIGN), and for scrape the
// day's reference pages (scripts/v2-spider-scrape-reference.mjs with WDB_KEY_CAMPAIGN). Output: results/measure-v2-spider-<track>-<campaign>/.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { outcomeSchema, taskSchema } from '../src/core/schema.ts';
import { ModelClient } from '../src/model/index.ts';
import { installReplayNetworkGuard } from '../src/run/replay.ts';
import { aggregate, answerOffset } from '../measure/aggregate.ts';
import { ModelCache, replayableCalls, replayTask } from '../measure/agent.ts';
import { coverage, probes, reference, sentences } from '../measure/coverage.ts';
import { gradeRetrieval } from '../measure/retrieval.ts';
import { renderOutcome } from '../measure/render.ts';
import { writeReport } from '../measure/report.ts';
import { pairedGap } from '../measure/stats.ts';
import { checkWindow, describeKeySet, gradeOnWindow, keySetHash, keySetSchema, retrievalOnWindow } from '../measure/window-keys.ts';

const option = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const TRACK = z.enum(['scrape', 'search']).parse(option('track'));
const CAMPAIGN = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).parse(option('campaign'));
const BASE = option('base') ?? 'measure-v2-spider-scrape';
const PROVIDER = 'spider';
const RUN = `wb-v2-core-${TRACK}-${PROVIDER}-${CAMPAIGN}`;
const CONTROL_RUN = `wb-v2-controls-${TRACK}-none-cli-${CAMPAIGN}`;
const KEYS_FROZEN = '2026-10-19';
const results = 'results';
const out = join(results, `measure-v2-${PROVIDER}-${TRACK}-${CAMPAIGN}`);
const privateDir = join(results, 'raw-private', `measure-v2-${PROVIDER}-${CAMPAIGN}`);
const stage = process.argv.includes('--controls') ? 'controls' : process.argv.includes('--report') ? 'report' : 'all';
const modelBaseUrl = process.env.WDB_MODEL_BASE_URL ?? 'http://127.0.0.1:8317';
const RULE = 'For each control, the paired difference (this run minus the posted one, on the same core tasks) has a 95% site-clustered bootstrap interval containing 0.';

const sha256 = body => createHash('sha256').update(body).digest('hex');
const sourceHashes = {};
const hashed = async path => { const body = await readFile(join(results, path)); sourceHashes[path] = sha256(body); return body.toString(); };
const lines = text => text.split('\n').filter(Boolean).map(line => JSON.parse(line));
const log = s => process.stderr.write(`${s}\n`);
const plain = value => JSON.parse(JSON.stringify(value));

// ---------- Inputs ----------

const baseSummary = JSON.parse(await hashed(`${BASE}/summary.json`));
const baseRows = lines(await hashed(`${BASE}/rows.jsonl`));
const tasks = z.array(taskSchema).parse(JSON.parse(await hashed(`wb-v2-corrected/tasks/${TRACK}.json`)));
const byId = new Map(tasks.map(t => [t.id, t]));
const core = JSON.parse(await hashed(`campaign-v2/core-${TRACK}.json`)).map(t => t.id).filter(id => byId.has(id));
const posted = baseSummary.tracks.find(t => t.track === TRACK);
const postedNone = new Map(lines(await hashed(`wb-v2-controls-${TRACK}-none-v1/results.jsonl`)).filter(r => r.mode === 'agent').map(r => [r.taskId, r.success]));

// The window: both key sets, the opening set's hash as the run recorded it before its first call, and the run's
// first and last provider calls inside it.
const openBody = await hashed(`${CAMPAIGN}/keys-open.json`);
const window = { open: keySetSchema.parse(JSON.parse(openBody)), close: stage === 'controls' ? null : keySetSchema.parse(JSON.parse(await hashed(`${CAMPAIGN}/keys-close.json`))) };

// ---------- Network: the model endpoint only, or nothing ----------

const networkLog = [];
const originalFetch = globalThis.fetch;
let restore;
let client = null;
if (stage === 'report') {
  globalThis.fetch = async input => { networkLog.push({ kind: 'blocked-network-dispatch', endpoint: String(input instanceof Request ? input.url : input) }); throw Error('Network forbidden in the report stage'); };
  restore = () => { globalThis.fetch = originalFetch; };
} else {
  restore = installReplayNetworkGuard(async e => { networkLog.push(e); }, `${modelBaseUrl}/v1/chat/completions`);
  client = new ModelClient({ baseUrl: modelBaseUrl });
}
// A control replay and a provider replay of one task open with the same request; separate caches keep the model
// endpoint's per-conversation sessions apart (see v2-spider-scrape-measure.mjs).
const controlCache = new ModelCache({ dir: join(privateDir, TRACK, 'model'), client });
const cache = new ModelCache({ dir: join(privateDir, TRACK, 'model-run'), client });

// Scrape only: the day's reference copies, for page coverage, noise and the correct-page control.
const refs = new Map();
if (TRACK === 'scrape') {
  for (const task of tasks) {
    if (task.source.kind === 'fixture') continue;
    const ref = await reference({ url: task.input.url, dir: join(privateDir, 'reference'), fetchMissing: false });
    if (ref && ref.status === 200 && ref.text) refs.set(task.id, ref);
  }
}
const sentencesOf = new Map(tasks.map(t => [t.id, refs.has(t.id) ? sentences(refs.get(t.id).text) : []]));
const probesOf = id => probes({ taskId: id, own: sentencesOf.get(id) ?? [], siblings: tasks.filter(t => t.site === byId.get(id).site && t.id !== id).map(t => sentencesOf.get(t.id) ?? []) });

let fidelity;
const rows = [];
const detail = new Map();
try {
  // ---------- Controls and the model-endpoint gate, on the frozen keys the posted controls were graded on ----------

  const compare = (name, ours, theirs, runs) => {
    const gap = pairedGap(ours, theirs);
    const [low, high] = gap.ci;
    const other = new Map(theirs.map(o => [o.taskId, o.value]));
    return {
      control: name, ...runs,
      ours: { tasks: ours.length, successes: ours.filter(o => o.value === 1).length },
      posted: { tasks: theirs.length, successes: theirs.filter(o => o.value === 1).length },
      pairedTasks: gap.pairedTasks, difference: gap.difference, ci: gap.ci,
      withinInterval: gap.pairedTasks > 0 && low !== null && high !== null && low <= 1e-12 && high >= -1e-12,
      disagreements: ours.filter(o => other.has(o.taskId) && o.value !== other.get(o.taskId)).map(o => ({ taskId: o.taskId, ours: o.value === 1, posted: other.get(o.taskId) === 1 })),
    };
  };
  const wanted = new Set(core);
  const oursNone = lines(await hashed(`${CONTROL_RUN}/results.jsonl`)).filter(r => r.provider === 'none' && r.mode === 'agent' && wanted.has(r.taskId)).map(r => ({ taskId: r.taskId, site: r.site, value: r.success ? 1 : 0 }));
  if (oursNone.length !== core.length) throw Error(`${CONTROL_RUN} holds ${oursNone.length} of ${core.length} core tasks`);
  const theirsNone = core.map(id => ({ taskId: id, site: byId.get(id).site, value: postedNone.get(id) ? 1 : 0 }));
  const controls = [compare('model alone', oursNone, theirsNone, { oursRun: CONTROL_RUN, postedRun: `wb-v2-controls-${TRACK}-none-v1` })];
  if (TRACK === 'scrape') {
    const control = [];
    for (const id of core) {
      const task = byId.get(id);
      const ref = refs.get(id);
      if (!ref) { control.push({ id, site: task.site, result: null, leftOut: task.source.kind === 'fixture' ? 'a test page that needs a browser; no copy of its rendered text here' : 'no usable copy of the page' }); continue; }
      const outcome = { kind: 'ok', ms: 0, billing: { usd: 0, basis: 'list-price', credits: null }, data: { track: 'scrape', finalUrl: task.input.url, markdown: `HTML document title: ${ref.title ?? ''}\nFirst HTML h1: ${ref.h1 ?? ''}\n\n${ref.text}` } };
      // The page copy is today's, so it is checked against today's key: the opening set's.
      const today = { ...task, expected: window.open.tasks[id]?.expected ?? task.expected };
      const held = gradeRetrieval(today, [outcome]);
      if (held.kind === 'graded' && !held.pass) { control.push({ id, site: task.site, result: null, leftOut: "the opening key is not in the day's copy of the page" }); continue; }
      const result = await replayTask({ task: today, calls: [{ outcome, args: { url: task.input.url } }], cache: controlCache });
      control.push({ id, site: task.site, result: { success: result.success, fields: result.fields }, leftOut: null });
    }
    const graded = control.filter(c => c.result);
    const oursPage = graded.map(c => ({ taskId: c.id, site: c.site, value: c.result.success ? 1 : 0 }));
    const postedPage = posted.controls.correctPage;
    if (postedPage.successes !== postedPage.tasks) throw Error('The posted correct-page control did not pass every page, so its rows are needed to pair it');
    controls.push({ ...compare('correct page given', oursPage, oursPage.map(o => ({ ...o, value: 1 })), { oursRun: "replayed in this build on the day's page copies", postedRun: `${BASE}, controls.correctPage` }), posted: { tasks: postedPage.tasks, successes: postedPage.successes }, leftOut: control.filter(c => !c.result).map(c => ({ taskId: c.id, why: c.leftOut })), failed: graded.filter(c => !c.result.success).map(c => ({ taskId: c.id, fields: c.result.fields })) });
  }
  const modelBackend = JSON.parse(await readFile(join(results, 'campaign-v2', `${CONTROL_RUN}-wallet.json`), 'utf8')).find(w => w.modelBackend)?.modelBackend ?? null;
  fidelity = { pass: controls.every(c => c.withinInterval), modelBackend, postedBackend: 'openai-compatible-proxy', rule: RULE, controls };
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'fidelity.json'), `${JSON.stringify(fidelity, null, 2)}\n`);
  log(`controls: ${controls.map(c => `${c.control} ${c.ours.successes}/${c.ours.tasks} against ${c.posted.successes}/${c.posted.tasks}, ${c.withinInterval ? 'within' : 'OUTSIDE'}`).join('; ')}`);
  if (stage === 'controls') { restore(); process.exit(fidelity.pass ? 0 : 1); }
  if (!fidelity.pass) throw Error('The model endpoint check failed; nothing is published');

  // ---------- The later run's rows ----------

  const events = lines(await hashed(`${RUN}/calls.jsonl`));
  const byTask = new Map();
  for (const e of events) {
    if (e.kind !== 'provider' || e.mode !== 'agent') continue;
    if (e.provider !== PROVIDER) throw Error(`${RUN} holds a call for ${e.provider}`);
    if (!e.privatePath.startsWith(`raw-private/${RUN}/`) || e.privatePath.includes('..')) throw Error(`Invalid private path for ${RUN}`);
    byTask.set(e.taskId, [...(byTask.get(e.taskId) ?? []), e]);
  }
  const dispatched = events.filter(e => e.kind === 'provider-dispatch').map(e => e.startedAt ?? e.at).filter(Boolean).sort();
  if (!dispatched.length) throw Error(`${RUN} records no provider dispatch`);
  const problems = checkWindow(window, { campaign: CAMPAIGN, taskIds: core, firstCallAt: dispatched[0], lastCallAt: dispatched.at(-1) });
  const recorded = JSON.parse(await readFile(join(results, 'campaign-v2', `${RUN}-wallet.json`), 'utf8')).find(w => w.phase === 'before')?.keys;
  if (recorded?.openSha256 !== keySetHash(openBody)) problems.push('the opening key set is not the one the run recorded before its first call');
  if (problems.length) throw Error(`The key window does not hold: ${problems.join('; ')}`);

  const load = async e => {
    const body = await readFile(join(results, e.privatePath));
    if (sha256(body) !== e.responseHash) throw Error(`Stored response hash mismatch: ${e.privatePath}`);
    return { outcome: outcomeSchema.parse(JSON.parse(body.toString())), args: e.request };
  };
  for (const id of core) {
    const task = byId.get(id);
    const stored = byTask.get(id) ?? [];
    if (!stored.length) throw Error(`No stored first call for core ${TRACK} ${PROVIDER} ${id}`);
    const all = await Promise.all(stored.map(load));
    const first = all[0].outcome;
    const rendered = renderOutcome(first);
    const calls = replayableCalls(all);
    // The agent's answer does not depend on the key: one replay, graded twice.
    const agent = await replayTask({ task, calls, cache });
    const { answer, ...onFrozen } = agent;
    const graded = gradeOnWindow(task, answer, agent.parse === 'answer', window);
    const frozenRetrieval = gradeRetrieval(task, calls.map(c => c.outcome));
    rows.push({
      track: TRACK, provider: null, taskId: id, site: task.site, family: task.family, core: true,
      retrieval: retrievalOnWindow(task, calls.map(c => c.outcome), window),
      firstCallOk: first.kind === 'ok',
      bytes: Buffer.byteLength(rendered, 'utf8'),
      answerOffset: TRACK === 'scrape' ? answerOffset(rendered, { ...task, expected: window.open.tasks[id]?.expected ?? task.expected }) : null,
      coverage: refs.has(id) ? coverage(rendered, probesOf(id)) : null,
      noise: refs.has(id) ? Buffer.byteLength(rendered, 'utf8') / Buffer.byteLength(refs.get(id).text, 'utf8') : null,
      titles: null,
      agent: { ...onFrozen, success: graded.success, fields: graded.fields },
      keys: { window: { passedOn: graded.passedOn, moved: graded.keyMoved }, frozen: { agent: onFrozen.success, retrieval: frozenRetrieval.kind === 'graded' ? frozenRetrieval.pass : null } },
    });
    detail.set(id, { calls: all.map(c => (c.outcome.kind === 'ok' ? { ok: true } : { ok: false, error: c.outcome.error, status: c.outcome.status, message: c.outcome.message, args: c.args })) });
    log(`${graded.success ? 'pass' : 'MISS'}${graded.success !== onFrozen.success ? ` (frozen keys: ${onFrozen.success ? 'pass' : 'miss'})` : ''} ${TRACK} ${id}`);
  }
} finally {
  restore();
}
const blocked = networkLog.filter(e => e.kind === 'blocked-network-dispatch');

// ---------- The base table, reproduced, then with the later run beside it ----------

const wallet = JSON.parse(await readFile(join(results, 'campaign-v2', `${RUN}-wallet.json`), 'utf8'));
const ranOn = [...new Set(wallet.map(e => e.at.slice(0, 10)))].sort();
const ROW = `${PROVIDER}-${ranOn.at(-1).replaceAll('-', '')}`;
if (baseRows.some(r => r.provider === ROW && r.track === TRACK)) throw Error(`${BASE} already holds a ${TRACK} row ${ROW}`);
for (const r of rows) r.provider = ROW;

const none = new Map(core.map(id => [id, postedNone.get(id) ?? false]));
const input = providers => { const t = { tasks: byId, core, full: tasks.map(t => t.id), coreProviders: providers, fullProviders: posted.full.map(f => f.provider), none }; return { scrape: t, search: t, map: t, crawl: t }; };
const withControl = track => ({ ...plain(track), controls: { ...plain(track).controls, ...(posted.controls.correctPage ? { correctPage: posted.controls.correctPage } : {}) } });
const postedProviders = posted.providers.map(p => p.provider);
const [alone] = aggregate(input(postedProviders), { rows: baseRows, control: [] }, [TRACK]);
const reproduced = isDeepStrictEqual(withControl(alone), posted);
const [together] = aggregate(input([...postedProviders, ROW]), { rows: [...baseRows, ...rows], control: [] }, [TRACK]);
const built = withControl(together);
// The same row graded on the frozen keys, for the number shown beside the ranked one. Never ranked.
const frozenRows = rows.map(r => ({ ...r, retrieval: r.keys.frozen.retrieval, agent: { ...r.agent, success: r.keys.frozen.agent } }));
const [onFrozen] = aggregate(input([...postedProviders, ROW]), { rows: [...baseRows, ...frozenRows], control: [] }, [TRACK]);
const frozenEntry = plain(onFrozen).providers.find(p => p.provider === ROW);

const changes = [];
for (const p of posted.providers) {
  const now = built.providers.find(x => x.provider === p.provider);
  const { tier: tierBefore, ...before } = p;
  const { tier: tierNow, ...after } = now ?? {};
  if (!isDeepStrictEqual(before, after)) changes.push({ track: TRACK, provider: p.provider, what: 'numbers' });
  else if (tierBefore !== tierNow) changes.push({ track: TRACK, provider: p.provider, what: 'tier', before: tierBefore, now: tierNow });
}
if (!isDeepStrictEqual(posted.controls, built.controls) || !isDeepStrictEqual(posted.full, built.full)) changes.push({ track: TRACK, provider: null, what: 'controls or full sets' });
if (posted.leader !== built.leader) changes.push({ track: TRACK, provider: built.leader, what: 'leader', before: posted.leader, now: built.leader });
const numbersChanged = changes.filter(c => c.what === 'numbers' || c.what === 'controls or full sets');

const gates = [
  ...baseSummary.gates,
  { name: `${TRACK}, ${ROW}: controls match the posted controls`, pass: fidelity.pass === true, detail: fidelity.controls.map(c => `${c.control} ${c.ours.successes}/${c.ours.tasks} against ${c.posted.successes}/${c.posted.tasks}`).join('; ') },
  { name: `${TRACK}, ${ROW}: the key window encloses the run and the opening set is the one recorded before it`, pass: true, detail: `${window.open.at} to ${window.close.at}` },
  { name: `${TRACK}, ${ROW}: the base rows alone reproduce the base ${TRACK} table`, pass: reproduced, detail: `${baseRows.filter(r => r.track === TRACK).length} rows from ${BASE}` },
  { name: `${TRACK}, ${ROW}: no earlier row's score, interval, cost or time changed`, pass: numbersChanged.length === 0, detail: numbersChanged.length ? JSON.stringify(numbersChanged) : `${changes.length} tier or leader changes` },
  { name: `${TRACK}, ${ROW}: no provider or other non-model network attempt`, pass: blocked.length === 0, detail: `${blocked.length} blocked, ${networkLog.length - blocked.length} model calls` },
];
const failed = gates.filter(g => !g.pass);
if (failed.length) { log(`build failed, nothing written: ${failed.map(g => `${g.name}: ${g.detail}`).join('; ')}`); process.exit(1); }

// ---------- Output ----------

const keysOpen = describeKeySet(window.open, core);
const keysClose = describeKeySet(window.close, core);
const movedInWindow = core.filter(id => !isDeepStrictEqual(window.open.tasks[id]?.expected, window.close.tasks[id]?.expected));
const mine = built.providers.find(p => p.provider === ROW);
const earlierIds = [...new Set(baseRows.filter(r => r.track === TRACK && (r.provider === PROVIDER || r.provider.startsWith(`${PROVIDER}-`))).map(r => r.provider))];
const summary = {
  version: 3,
  source: `${BASE} with a later Spider ${TRACK} run added, graded on the keys of its own window, measured under docs/MEASURE-v2.md`,
  model: baseSummary.model,
  gates,
  referencePages: baseSummary.referencePages,
  sourceHashes,
  addon: { ...baseSummary.addon, [`${TRACK}-${CAMPAIGN}`]: { provider: PROVIDER, row: ROW, run: RUN, ranOn, base: BASE, keysFrozen: KEYS_FROZEN, keys: { campaign: CAMPAIGN, open: window.open.at, close: window.close.at, openSha256: keySetHash(openBody), live: keysOpen.live, moved: keysOpen.moved, keptFrozen: keysOpen.frozen, movedInWindow }, onFrozenKeys: { agent: frozenEntry.agent, retrieval: frozenEntry.retrieval }, modelBackend: fidelity.modelBackend, fidelity: { pass: fidelity.pass, rule: fidelity.rule }, changes } },
  tracks: baseSummary.tracks.map(t => (t.track === TRACK ? built : t)),
};
await writeFile(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
await writeFile(join(out, 'rows.jsonl'), `${[...baseRows, ...rows].map(r => JSON.stringify(r)).join('\n')}\n`);

const pct = v => `${Math.round(v * 100)}%`;
const cents = usd => (usd === null ? 'n/a' : `${(usd * 100).toFixed(2)}¢`);
const show = v => (v === null || v === undefined ? 'no answer' : `\`${String(v).slice(0, 70)}\``);
const callText = c => (c.ok ? 'ok' : `${c.error}${c.status === null || c.status === undefined ? '' : ` ${c.status}`}: ${c.message}`);
const after = [`## Spider on ${TRACK}, a later run graded on its own key window`, ''];
after.push(
  `Web Data Bench ran Spider on ${ranOn.join(' and ')} on the same ${core.length} core tasks, with the same harness, agent prompt, limits and default lane, and the adapter and settings frozen on 2026-10-17. That run is the row \`${ROW}\`: ${mine.agent.successes}/${mine.agent.tasks} (${pct(mine.agent.rate)}), answer in response ${mine.retrieval.successes}/${mine.retrieval.tasks}, tier ${mine.tier}, cost per finished task ${cents(mine.costPerSuccessUsd)}. ${earlierIds.length ? `Earlier Spider rows on this track (${earlierIds.map(id => `\`${id}\``).join(', ')}) are unchanged.` : ''}`,
  '',
  `On the keys frozen on ${KEYS_FROZEN}, the same answers score ${frozenEntry.agent.successes}/${frozenEntry.agent.tasks} (${pct(frozenEntry.agent.rate)}). That number is shown beside the ranked one and is never ranked.`,
  '',
  '### The key window',
  '',
  `Every posted row was graded on keys frozen while it ran. A later row is graded the same way: the bench resolved every core task's key again from its own recipe at ${window.open.at} (opening set) and at ${window.close.at} (closing set), and a task passes on either. The opening set's hash was recorded before the first provider call. ${keysOpen.moved} of ${keysOpen.tasks} keys had moved since ${KEYS_FROZEN}; ${movedInWindow.length} moved during the run${movedInWindow.length ? ` (${movedInWindow.join(', ')})` : ''}. ${keysOpen.frozen.length} kept their frozen key: ${keysOpen.frozen.map(f => `${f.taskId} (${f.reason})`).join('; ') || 'none'}.${keysClose.frozen.length !== keysOpen.frozen.length ? ` The closing set kept ${keysClose.frozen.length}.` : ''}`,
  '',
  '### Model endpoint',
  '',
  `Controls were run through the model endpoint (backend ${fidelity.modelBackend}) before any Spider call, on the frozen keys the posted controls were graded on. ${fidelity.rule}`,
  '',
  '| Control | Posted | This endpoint | Tasks that differ | Paired difference | 95% interval | Within |',
  '|---|---|---|---|---|---|---|',
  ...fidelity.controls.map(c => `| ${c.control} | ${c.posted.successes}/${c.posted.tasks} | ${c.ours.successes}/${c.ours.tasks} | ${c.disagreements.length} | ${Math.round((c.difference ?? 0) * 100)} | ${Math.round(c.ci[0] * 100)} to ${Math.round(c.ci[1] * 100)} | ${c.withinInterval ? 'yes' : 'no'} |`),
  '',
);
const failedCalls = rows.flatMap(r => detail.get(r.taskId).calls.map((c, i) => ({ taskId: r.taskId, n: i + 1, pass: r.agent.success, ...c })).filter(c => !c.ok));
const callCount = rows.reduce((n, r) => n + detail.get(r.taskId).calls.length, 0);
after.push('### Calls and misses', '', failedCalls.length ? `${failedCalls.length} of Spider's ${callCount} ${TRACK} calls failed. Each is counted as it came back:` : `None of Spider's ${callCount} ${TRACK} calls failed.`, '', ...failedCalls.map(c => `- ${c.taskId}, call ${c.n}: ${callText(c)}. \`${JSON.stringify(c.args)}\`. The agent ${c.pass ? 'still finished' : 'missed'} the task.`), ...(failedCalls.length ? [''] : []));
const missed = rows.filter(r => !r.agent.success || r.retrieval === false || r.keys.frozen.agent !== r.agent.success);
if (missed.length) {
  after.push('| Task | Window keys | Frozen keys | Answer in response | Agent answered | Key moved |', '|---|---|---|---|---|---|');
  for (const r of missed) after.push(`| ${r.taskId} | ${r.agent.success ? `pass (${r.keys.window.passedOn})` : 'miss'} | ${r.keys.frozen.agent ? 'pass' : 'miss'} | ${r.retrieval === null ? 'n/a' : r.retrieval ? 'yes' : 'no'} | ${r.agent.fields.map(f => `${f.name}: ${show(f.got)}`).join('; ')} | ${r.keys.window.moved ? 'yes' : 'no'} |`);
  after.push('');
} else after.push('No task was missed.', '');
const intro = [`# v2 ${TRACK}, with a later Spider run graded on its own key window`, '', `The tables below are ${BASE} with one more ${TRACK} row, \`${ROW}\`. No other provider was called again, and the build checks that no earlier row moved. The gates from the base build are kept as they were.`, ''];
await writeReport({ summary, out, intro, after });

// The folder the site reads (site/src/data/campaigns/README.md). Copy it to site/src/data/addons/v2-spider-<track>-<campaign>/.
const day = iso => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const note = [
  `Web Data Bench ran Spider on ${ranOn.map(day).join(' and ')}, on the same ${core.length} tasks with the same harness and grader.`,
  `It is graded on each task's key as resolved at the start and the end of the run, the way every posted row was graded on the keys of its own day; ${keysOpen.moved} of ${keysOpen.tasks} keys had changed since ${day(KEYS_FROZEN)}.`,
  `On the keys frozen on ${day(KEYS_FROZEN)} it scores ${frozenEntry.agent.successes} of ${frozenEntry.agent.tasks}.`,
  ...(earlierIds.length ? ['Earlier Spider runs stay under it.'] : []),
  ...(fidelity.modelBackend === fidelity.postedBackend ? [] : ["The agent's model was reached through a different client. The control tasks showed no gap between the two clients that rules out chance."]),
].join(' ');
const folder = join(out, 'site-addon');
await mkdir(folder, { recursive: true });
await writeFile(join(folder, 'addon.json'), `${JSON.stringify({ addsTo: 'v2', campaign: `measure-v2-${PROVIDER}-${TRACK}-${CAMPAIGN}`, date: ranOn.at(-1), note, providers: [{ id: PROVIDER, name: 'Spider' }], rowIds: { [PROVIDER]: ROW }, tracks: { [TRACK]: `${TRACK}.json` }, sources: [`results/measure-v2-${PROVIDER}-${TRACK}-${CAMPAIGN}`, `results/${RUN}`, `results/${CAMPAIGN}`] }, null, 2)}\n`);
await writeFile(join(folder, `${TRACK}.json`), `${JSON.stringify(built, null, 2)}\n`);
log(`cache hits ${cache.hits + controlCache.hits}, misses ${cache.misses + controlCache.misses}; ${TRACK} ${ROW} ${mine.agent.successes}/${mine.agent.tasks} tier ${mine.tier} (frozen keys ${frozenEntry.agent.successes}/${frozenEntry.agent.tasks})`);
