// Measures a later Spider run on the v2 scrape core under docs/MEASURE-v2.md and adds it beside Spider's posted
// scrape row. Spider's posted row (wb-v2-full-scrape-spider-v1, 2026-10-19) stays exactly as posted, under its own id.
// The later run is a second row of the same provider on the same frozen tasks and keys, under the id
// `spider-<yyyymmdd>`, and it is the one compared with the leader. The base is results/measure-v2-spider, the posted
// build with Spider's search, map and crawl rows. No other provider is replayed: their rows are taken as they are,
// and the build stops unless they alone reproduce the posted scrape table and none of their numbers moved.
//
//   node --experimental-strip-types scripts/v2-spider-scrape-measure.mjs --controls   the two controls and the gate
//   node --experimental-strip-types scripts/v2-spider-scrape-measure.mjs              replay, then report
//   node --experimental-strip-types scripts/v2-spider-scrape-measure.mjs --report     cached replays only, no network
//
// Controls come first, before any Spider call. The posted campaign reached the model through an OpenAI-compatible
// proxy; this one reaches it through WDB_MODEL_BASE_URL. Model alone is rerun by scripts/v2-spider.mjs scrape controls.
// The correct-page control is replayed here: each core page's title and first H1 lines followed by its reference text,
// as docs/MEASURE-v2.md builds it. The posted copies of those pages are not in this repository, so the text is today's
// (scripts/v2-spider-scrape-reference.mjs), and a page whose frozen key is no longer in its own text is left out.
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

const PROVIDER = 'spider';
const TRACK = 'scrape';
const RUN = `wb-v2-core-${TRACK}-${PROVIDER}-v1`;
const CONTROL_RUN = `wb-v2-controls-${TRACK}-none-cli-v1`;
const POSTED_RUN = 'wb-v2-full-scrape-spider-v1';
const POSTED_DAY = '2026-10-19';
const results = 'results';
const out = join(results, 'measure-v2-spider-scrape');
const privateDir = join(results, 'raw-private', 'measure-v2-spider-scrape');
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

const baseSummary = JSON.parse(await hashed('measure-v2-spider/summary.json'));
const baseRows = lines(await hashed('measure-v2-spider/rows.jsonl'));
const tasks = z.array(taskSchema).parse(JSON.parse(await hashed(`wb-v2-corrected/tasks/${TRACK}.json`)));
const byId = new Map(tasks.map(t => [t.id, t]));
const core = JSON.parse(await hashed(`campaign-v2/core-${TRACK}.json`)).map(t => t.id).filter(id => byId.has(id));
const posted = baseSummary.tracks.find(t => t.track === TRACK);
const postedNone = new Map(lines(await hashed(`wb-v2-controls-${TRACK}-none-v1/results.jsonl`)).filter(r => r.mode === 'agent').map(r => [r.taskId, r.success]));

// Today's reference text for every page of the sites the core uses. Pages with no usable copy have no coverage.
const refs = new Map();
for (const task of tasks) {
  if (task.source.kind === 'fixture') continue;
  const ref = await reference({ url: task.input.url, dir: join(privateDir, 'reference'), fetchMissing: false });
  if (ref && ref.status === 200 && ref.text) refs.set(task.id, ref);
}
const sentencesOf = new Map(tasks.map(t => [t.id, refs.has(t.id) ? sentences(refs.get(t.id).text) : []]));
const probesOf = id => {
  const task = byId.get(id);
  return probes({ taskId: id, own: sentencesOf.get(id) ?? [], siblings: tasks.filter(t => t.site === task.site && t.id !== id).map(t => sentencesOf.get(t.id) ?? []) });
};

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
// Two caches. A control replay and a provider replay of one task open with the same request, and the model endpoint
// used here keeps a live session for each conversation, so a first turn answered from the other replay's cache would
// leave the second turn with no session to continue.
const controlCache = new ModelCache({ dir: join(privateDir, 'model'), client });
const cache = new ModelCache({ dir: join(privateDir, 'model-run'), client });

let control;
let fidelity;
const rows = [];
const detail = new Map();
try {
  // ---------- Controls and the model-endpoint gate ----------

  /** The correct-page control's one tool response: the page's title and first H1 lines, then its text. */
  const correctPage = id => {
    const ref = refs.get(id);
    if (!ref) return null;
    return { kind: 'ok', ms: 0, billing: { usd: 0, basis: 'list-price', credits: null }, data: { track: 'scrape', finalUrl: byId.get(id).input.url, markdown: `HTML document title: ${ref.title ?? ''}\nFirst HTML h1: ${ref.h1 ?? ''}\n\n${ref.text}` } };
  };
  control = [];
  for (const id of core) {
    const task = byId.get(id);
    const outcome = correctPage(id);
    if (!outcome) { control.push({ id, site: task.site, result: null, leftOut: task.source.kind === 'fixture' ? 'a test page that needs a browser; no copy of its rendered text here' : 'no usable copy of the page' }); continue; }
    const held = gradeRetrieval(task, [outcome]);
    if (held.kind === 'graded' && !held.pass) { control.push({ id, site: task.site, result: null, leftOut: 'the frozen key is no longer in the page' }); continue; }
    const result = await replayTask({ task, calls: [{ outcome, args: { url: task.input.url } }], cache: controlCache });
    control.push({ id, site: task.site, result: { success: result.success, fields: result.fields }, leftOut: null });
    log(`${result.success ? 'pass' : 'MISS'} correct-page ${id}`);
  }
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
  const graded = control.filter(c => c.result);
  const oursPage = graded.map(c => ({ taskId: c.id, site: c.site, value: c.result.success ? 1 : 0 }));
  // The posted control passed every page it graded (38 of 38), and its per-page rows are not public. So each page
  // graded here is paired with a posted pass.
  const postedPage = posted.controls.correctPage;
  if (postedPage.successes !== postedPage.tasks) throw Error('The posted correct-page control did not pass every page, so its rows are needed to pair it');
  const theirsPage = oursPage.map(o => ({ ...o, value: 1 }));
  const modelBackend = JSON.parse(await readFile(join(results, 'campaign-v2', `${CONTROL_RUN}-wallet.json`), 'utf8')).find(w => w.modelBackend)?.modelBackend ?? null;
  const controls = [
    compare('model alone', oursNone, theirsNone, { oursRun: CONTROL_RUN, postedRun: `wb-v2-controls-${TRACK}-none-v1` }),
    { ...compare('correct page given', oursPage, theirsPage, { oursRun: 'replayed in this build on pages fetched for it', postedRun: 'results/measure-v2-string, controls.correctPage' }), posted: { tasks: postedPage.tasks, successes: postedPage.successes }, leftOut: control.filter(c => !c.result).map(c => ({ taskId: c.id, why: c.leftOut })), failed: graded.filter(c => !c.result.success).map(c => ({ taskId: c.id, fields: c.result.fields })) },
  ];
  fidelity = { pass: controls.every(c => c.withinInterval), modelBackend, postedBackend: 'openai-compatible-proxy', rule: RULE, controls };
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'fidelity.json'), `${JSON.stringify(fidelity, null, 2)}\n`);
  log(`controls: ${controls.map(c => `${c.control} ${c.ours.successes}/${c.ours.tasks} against ${c.posted.successes}/${c.posted.tasks}, ${c.withinInterval ? 'within' : 'OUTSIDE'}`).join('; ')}`);
  if (stage === 'controls') { restore(); process.exit(fidelity.pass ? 0 : 1); }
  if (!fidelity.pass) throw Error('The model endpoint check failed; nothing is published');

  // ---------- The later run's rows ----------

  const byTask = new Map();
  for (const e of lines(await hashed(`${RUN}/calls.jsonl`))) {
    if (e.kind !== 'provider' || e.mode !== 'agent') continue;
    if (e.provider !== PROVIDER) throw Error(`${RUN} holds a call for ${e.provider}`);
    if (!e.privatePath.startsWith(`raw-private/${RUN}/`) || e.privatePath.includes('..')) throw Error(`Invalid private path for ${RUN}`);
    byTask.set(e.taskId, [...(byTask.get(e.taskId) ?? []), e]);
  }
  const load = async e => {
    const body = await readFile(join(results, e.privatePath));
    if (sha256(body) !== e.responseHash) throw Error(`Stored response hash mismatch: ${e.privatePath}`);
    return { outcome: outcomeSchema.parse(JSON.parse(body.toString())), args: e.request, responseHash: e.responseHash };
  };
  for (const id of core) {
    const task = byId.get(id);
    const events = byTask.get(id) ?? [];
    if (!events.length) throw Error(`No stored first call for core ${TRACK} ${PROVIDER} ${id}`);
    const all = await Promise.all(events.map(load));
    const first = all[0].outcome;
    const rendered = renderOutcome(first);
    const calls = replayableCalls(all);
    const retrieval = gradeRetrieval(task, calls.map(c => c.outcome));
    const agent = await replayTask({ task, calls, cache });
    const { answer, ...publicAgent } = agent;
    void answer;
    const ref = refs.get(id);
    rows.push({
      track: TRACK, provider: null, taskId: id, site: task.site, family: task.family, core: true,
      retrieval: retrieval.kind === 'graded' ? retrieval.pass : null,
      firstCallOk: first.kind === 'ok',
      bytes: Buffer.byteLength(rendered, 'utf8'),
      answerOffset: answerOffset(rendered, task),
      coverage: ref ? coverage(rendered, probesOf(id)) : null,
      noise: ref ? Buffer.byteLength(rendered, 'utf8') / Buffer.byteLength(ref.text, 'utf8') : null,
      titles: null,
      agent: publicAgent,
    });
    detail.set(id, { calls: all.map(c => (c.outcome.kind === 'ok' ? { ok: true } : { ok: false, error: c.outcome.error, status: c.outcome.status, message: c.outcome.message, args: c.args })) });
    log(`${agent.success ? 'pass' : 'MISS'} ${TRACK} ${id}`);
  }
} finally {
  restore();
}
const blocked = networkLog.filter(e => e.kind === 'blocked-network-dispatch');

// ---------- The posted table, reproduced, then with the later run beside it ----------

const wallet = JSON.parse(await readFile(join(results, 'campaign-v2', `${RUN}-wallet.json`), 'utf8'));
const ranOn = [...new Set(wallet.map(e => e.at.slice(0, 10)))].sort();
const ROW = `${PROVIDER}-${ranOn.at(-1).replaceAll('-', '')}`;
for (const r of rows) r.provider = ROW;

const none = new Map(core.map(id => [id, postedNone.get(id) ?? false]));
const input = providers => { const t = { tasks: byId, core, full: tasks.map(t => t.id), coreProviders: providers, fullProviders: posted.full.map(f => f.provider), none }; return { scrape: t, search: t, map: t, crawl: t }; };
// The posted correct-page control is kept as posted: its rows are not public, so it is not recomputed.
const withControl = track => ({ ...plain(track), controls: { ...plain(track).controls, correctPage: posted.controls.correctPage } });
const postedProviders = posted.providers.map(p => p.provider);
const [alone] = aggregate(input(postedProviders), { rows: baseRows, control: [] }, [TRACK]);
const reproduced = isDeepStrictEqual(withControl(alone), posted);
const [together] = aggregate(input([...postedProviders, ROW]), { rows: [...baseRows, ...rows], control: [] }, [TRACK]);
const built = withControl(together);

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
  { name: 'Scrape, later run: model-alone and correct-page controls match the posted controls', pass: fidelity.pass === true, detail: fidelity.controls.map(c => `${c.control} ${c.ours.successes}/${c.ours.tasks} against ${c.posted.successes}/${c.posted.tasks}`).join('; ') },
  { name: 'Scrape, later run: the posted rows alone reproduce the posted scrape table', pass: reproduced, detail: `${baseRows.filter(r => r.track === TRACK).length} posted scrape rows` },
  { name: "Scrape, later run: no posted row's score, interval, cost or time changed, Spider's posted row included", pass: numbersChanged.length === 0, detail: numbersChanged.length ? JSON.stringify(numbersChanged) : `${changes.length} tier or leader changes` },
  { name: 'Scrape, later run: no provider or other non-model network attempt', pass: blocked.length === 0, detail: `${blocked.length} blocked, ${networkLog.length - blocked.length} model calls` },
];
const failed = gates.filter(g => !g.pass);
if (failed.length) { log(`build failed, nothing written: ${failed.map(g => `${g.name}: ${g.detail}`).join('; ')}`); process.exit(1); }

// ---------- October against today, task by task ----------

const readOptional = async name => (existsSync(join(out, name)) ? JSON.parse(await readFile(join(out, name), 'utf8')) : null);
const drift = await readOptional('drift.json');
const reconciliation = await readOptional('reconciliation.json');
const before = new Map(baseRows.filter(r => r.track === TRACK && r.provider === PROVIDER && r.core).map(r => [r.taskId, r]));
const postedCalls = new Map();
for (const e of lines(await hashed(`${POSTED_RUN}/calls.jsonl`))) if (e.kind === 'provider' && e.mode === 'agent' && !postedCalls.has(e.taskId)) postedCalls.set(e.taskId, e);
const firstNow = new Map();
for (const e of lines(await readFile(join(results, RUN, 'calls.jsonl'), 'utf8'))) if (e.kind === 'provider' && e.mode === 'agent' && !firstNow.has(e.taskId)) firstNow.set(e.taskId, e);
const got = r => Object.fromEntries(r.agent.fields.map(f => [f.name, f.got ?? null]));
const comparison = core.map(id => {
  const was = before.get(id);
  const now = rows.find(r => r.taskId === id);
  if (!was) throw Error(`No posted Spider row for ${id}`);
  const d = drift?.tasks.find(x => x.taskId === id) ?? null;
  const sameResponse = postedCalls.get(id)?.responseHash === firstNow.get(id)?.responseHash;
  const outputChanged = was.firstCallOk !== now.firstCallOk || was.retrieval !== now.retrieval || was.bytes !== now.bytes;
  const flipped = was.agent.success !== now.agent.success;
  let why = null;
  if (flipped) {
    if (d?.drifted) why = 'the key moved';
    else if (was.retrieval !== now.retrieval || was.firstCallOk !== now.firstCallOk) why = "Spider's output changed: the answer was in one response and not the other";
    else if (isDeepStrictEqual(got(was), got(now))) why = 'same answer, graded differently';
    else why = outputChanged ? "Spider's output changed in size, and the agent read a different answer from it" : 'the same size of output; the agent answered differently';
  }
  return {
    taskId: id, flipped, direction: !flipped ? null : now.agent.success ? 'miss in October, pass now' : 'pass in October, miss now', why,
    october: { agent: was.agent.success, answerInResponse: was.retrieval, firstCallOk: was.firstCallOk, bytes: was.bytes, answered: got(was) },
    now: { agent: now.agent.success, answerInResponse: now.retrieval, firstCallOk: now.firstCallOk, bytes: now.bytes, answered: got(now) },
    identicalFirstResponse: sameResponse,
    keyMoved: d ? (d.error ? null : d.drifted) : null, keyCheck: d ? (d.error ? `could not be checked: ${d.error}` : d.drifted ? { frozen: d.frozen, live: d.live, agentPassLive: d.agentPassLive ?? null } : 'same') : 'not checked',
  };
});

// ---------- Output ----------

const tracks = baseSummary.tracks.map(t => (t.track === TRACK ? built : t));
const mine = built.providers.find(p => p.provider === ROW);
const postedRow = built.providers.find(p => p.provider === PROVIDER);
const costBasis = { reportedCalls: 0, reservedCalls: 0 };
for (const e of firstNow.values()) void e;
for (const e of lines(await readFile(join(results, RUN, 'calls.jsonl'), 'utf8'))) if (e.kind === 'provider' && e.mode === 'agent') { if (e.billing?.basis === 'reported') costBasis.reportedCalls++; else costBasis.reservedCalls++; }
const summary = {
  version: 3,
  source: 'results/measure-v2-spider with a later Spider scrape run added beside its posted row, measured under docs/MEASURE-v2.md',
  model: baseSummary.model,
  gates,
  referencePages: baseSummary.referencePages,
  sourceHashes,
  addon: { ...baseSummary.addon, scrape: { provider: PROVIDER, row: ROW, run: RUN, ranOn, postedRow: PROVIDER, postedRun: POSTED_RUN, postedDay: POSTED_DAY, keysFrozen: '2026-10-19', postedBuild: 'results/measure-v2-spider', modelBackend: fidelity.modelBackend, fidelity: { pass: fidelity.pass, rule: fidelity.rule }, referencePagesToday: { usable: refs.size, coreUsable: core.filter(id => refs.has(id)).length }, costBasis, changes } },
  tracks,
};
await writeFile(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
await writeFile(join(out, 'rows.jsonl'), `${[...baseRows, ...rows].map(r => JSON.stringify(r)).join('\n')}\n`);
await writeFile(join(out, 'comparison.json'), `${JSON.stringify({ provider: PROVIDER, track: TRACK, october: { run: POSTED_RUN, day: POSTED_DAY, agent: `${postedRow.agent.successes}/${postedRow.agent.tasks}` }, now: { run: RUN, day: ranOn.at(-1), agent: `${mine.agent.successes}/${mine.agent.tasks}` }, flipped: comparison.filter(c => c.flipped).length, identicalFirstResponses: comparison.filter(c => c.identicalFirstResponse).length, tasks: comparison }, null, 2)}\n`);

const pct = v => `${Math.round(v * 100)}%`;
const cents = usd => (usd === null ? 'n/a' : `${(usd * 100).toFixed(2)}¢`);
const show = v => (v === null || v === undefined ? 'no answer' : `\`${String(v).slice(0, 70)}\``);
const answered = a => Object.entries(a).map(([k, v]) => `${k}: ${show(v)}`).join('; ');
const callText = c => (c.ok ? 'ok' : `${c.error}${c.status === null || c.status === undefined ? '' : ` ${c.status}`}: ${c.message}`);
const keyText = c => (typeof c.keyCheck === 'string' ? (c.keyCheck === 'same' ? 'no' : c.keyCheck) : `yes${c.keyCheck.agentPassLive === true ? ', and today\'s answer matches the live key' : c.keyCheck.agentPassLive === false ? ', and today\'s answer does not match the live key' : ''}`);
const after = ['## Spider on scrape, a later run', ''];
after.push(
  `Spider's posted scrape row is OpenCore's run of ${POSTED_DAY} (${POSTED_RUN}): ${postedRow.agent.successes}/${postedRow.agent.tasks}. It is the row \`${PROVIDER}\` in the scrape table above and it is unchanged. Web Data Bench ran Spider again on ${ranOn.join(' and ')} on the same ${core.length} frozen core tasks, with the same harness, agent prompt, limits and default lane, the adapter and settings frozen on 2026-10-17 and the keys frozen on 2026-10-19. That run is the row \`${ROW}\`: ${mine.agent.successes}/${mine.agent.tasks} (${pct(mine.agent.rate)}), answer in response ${mine.retrieval.successes}/${mine.retrieval.tasks}, tier ${mine.tier}, cost per finished task ${cents(mine.costPerSuccessUsd)}.`,
  '',
  `Both rows are in the table so the posted one can be read beside the new one. No other provider was called again, and the build checks that no posted row moved.${changes.some(c => c.what === 'leader') ? ` The later row leads the track, so gaps are measured against it.` : ''}${changes.some(c => c.what === 'tier') ? ` Tier changes that follow from it: ${changes.filter(c => c.what === 'tier').map(c => `${c.provider}, ${c.before} to ${c.now}`).join('; ')}.` : ''}`,
  '',
  `One setting differs from the posted run. In October Spider's account had no other user, and the harness read the wallet before and after each call to cost it. This run shared its account with other runs, so the meter was left off and each call is costed at what its response reported${costBasis.reservedCalls ? `; ${costBasis.reservedCalls} calls reported no cost and are counted at the 0.02 USD reserved for them` : ''}.`,
  '',
  `Page coverage and noise for the later row compare each response with a copy of the page fetched on the day of the run (${refs.size} pages usable, ${core.filter(id => refs.has(id)).length} of the ${core.length} core pages). The posted rows used copies fetched on 2026-10-20.`,
  '',
  '### Model endpoint',
  '',
  `The posted runs reached Claude Haiku 5.5 through an OpenAI-compatible proxy. This run reached it through the Claude Code CLI (scripts/model-shim.mjs, backend ${fidelity.modelBackend}). Both scrape controls were run through it before any Spider call. ${fidelity.rule}`,
  '',
  '| Control | Posted | This endpoint | Tasks that differ | Paired difference | 95% interval | Within |',
  '|---|---|---|---|---|---|---|',
  ...fidelity.controls.map(c => `| ${c.control} | ${c.posted.successes}/${c.posted.tasks} | ${c.ours.successes}/${c.ours.tasks} | ${c.disagreements.length} | ${Math.round((c.difference ?? 0) * 100)} | ${Math.round(c.ci[0] * 100)} to ${Math.round(c.ci[1] * 100)} | ${c.withinInterval ? 'yes' : 'no'} |`),
  '',
);
const page = fidelity.controls.find(c => c.control === 'correct page given');
after.push(`The posted copies of the pages are not public, so the correct-page control here uses the pages as they are today. ${page.leftOut.length} of the ${core.length} core pages are left out: ${page.leftOut.map(l => `${l.taskId} (${l.why})`).join('; ') || 'none'}. The posted control passed all ${page.posted.tasks} pages it graded and its per-page rows are not public, so each page graded here is paired with a posted pass.${page.failed.length ? ` Failed here: ${page.failed.map(f => `${f.taskId} (the model answered ${f.fields.map(x => `${x.name}: ${show(x.got)}`).join('; ')}${drift?.tasks.find(t => t.taskId === f.taskId)?.drifted ? '; the key has moved since the freeze, so the page given was right and the frozen key was not' : ''})`).join('; ')}.` : ''}`, '');

const failedCalls = rows.flatMap(r => detail.get(r.taskId).calls.map((c, i) => ({ taskId: r.taskId, n: i + 1, pass: r.agent.success, ...c })).filter(c => !c.ok));
const callCount = rows.reduce((n, r) => n + detail.get(r.taskId).calls.length, 0);
after.push('### Calls and misses', '', failedCalls.length ? `${failedCalls.length} of Spider's ${callCount} scrape calls failed. Each is counted as it came back:` : `None of Spider's ${callCount} scrape calls failed.`, '', ...failedCalls.map(c => `- ${c.taskId}, call ${c.n}: ${callText(c)}. \`${JSON.stringify(c.args)}\`. The agent ${c.pass ? 'still finished' : 'missed'} the task.`), ...(failedCalls.length ? [''] : []));
const missed = comparison.filter(c => !c.now.agent || c.now.answerInResponse === false);
if (missed.length) {
  after.push('| Task | Agent | Answer in response | Agent answered | Key moved since the freeze |', '|---|---|---|---|---|');
  for (const c of missed) after.push(`| ${c.taskId} | ${c.now.agent ? 'pass' : 'miss'} | ${c.now.answerInResponse === null ? 'n/a' : c.now.answerInResponse ? 'yes' : 'no'} | ${answered(c.now.answered)} | ${keyText(c)} |`);
  after.push('');
} else after.push('No task was missed.', '');

const flips = comparison.filter(c => c.flipped);
after.push(`### ${POSTED_DAY} against ${ranOn.at(-1)}, task by task`, '', `${comparison.length - flips.length} of the ${comparison.length} tasks came out the same in both runs: ${comparison.filter(c => !c.flipped && c.now.agent).length} passed both times and ${comparison.filter(c => !c.flipped && !c.now.agent).length} missed both times. ${flips.length} flipped: ${flips.filter(c => c.now.agent).length} from a miss to a pass and ${flips.filter(c => !c.now.agent).length} from a pass to a miss. Spider's first response was byte for byte the same on ${comparison.filter(c => c.identicalFirstResponse).length} tasks. comparison.json has every task.`, '');
if (flips.length) {
  after.push('| Task | October | Today | Why | Key moved | Response size, October to today | Answered in October | Answered today |', '|---|---|---|---|---|---|---|---|');
  for (const c of flips) after.push(`| ${c.taskId} | ${c.october.agent ? 'pass' : 'miss'} | ${c.now.agent ? 'pass' : 'miss'} | ${c.why} | ${keyText(c)} | ${c.october.bytes} to ${c.now.bytes} bytes | ${answered(c.october.answered)} | ${answered(c.now.answered)} |`);
  after.push('');
}
const both = comparison.filter(c => !c.flipped && !c.now.agent);
if (both.length) after.push(`Missed in both runs: ${both.map(c => `${c.taskId} (${c.now.firstCallOk ? `answered ${answered(c.now.answered)}` : 'the call failed'}; key moved: ${keyText(c)})`).join('; ')}.`, '');
if (drift) {
  const missedAgent = drift.tasks.filter(t => t.agentPass === false);
  const live = missedAgent.filter(t => t.drifted && t.agentPassLive === true);
  after.push('### Keys that moved', '', `Keys froze on ${drift.keysFrozen}. drift.json resolves again, from its live source, the key of every task this run missed and of every task that flipped, checked ${drift.at.slice(0, 10)}: ${drift.checked} checked, ${drift.drifted} moved, ${drift.errors} could not be checked. The frozen-key score is the headline. Against the live keys, ${live.length} of the ${missedAgent.length} tasks the later run missed would pass.`, '');
}
if (reconciliation) after.push('### Spend', '', reconciliation.summary, '');
const intro = ['# v2, re-measured, with Spider run again on scrape', '', `The tables below are the posted build with Spider's later runs added. Search, map and crawl are as in results/measure-v2-spider. The scrape table has one more row, \`${ROW}\`, a later run of Spider beside its posted row. Everything else comes from the stored v2 provider responses under docs/MEASURE-v2.md, and no other provider was called again. The gates named "Posted build" are the posted build's own.`, ''];
await writeReport({ summary, out, intro, after });

// The folder the site reads (site/src/data/campaigns/README.md). Copy it to site/src/data/addons/v2-spider-scrape/.
const day = iso => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const note = [
  `Web Data Bench ran Spider again on ${ranOn.map(day).join(' and ')}, on the same ${core.length} frozen tasks with the same harness and grader, against the keys frozen on ${day('2026-10-19')}.`,
  `OpenCore's run of ${day(POSTED_DAY)} is kept under it as the earlier run.`,
  ...(flips.length ? [`${flips.length} of the ${comparison.length} tasks came out differently in the two runs.`] : [`All ${comparison.length} tasks came out the same in the two runs.`]),
  ...(drift && drift.tasks.some(t => t.agentPass === false) ? [`On ${drift.tasks.filter(t => t.agentPass === false && t.drifted).length} of the ${drift.tasks.filter(t => t.agentPass === false).length} tasks the later run missed, the answer had changed since the keys were frozen, and on ${drift.tasks.filter(t => t.agentPass === false && t.drifted && t.agentPassLive === true).length} of those its answer matches the new one.`] : []),
  ...(fidelity.modelBackend === fidelity.postedBackend ? [] : ["The agent's model was reached through a different client. The control tasks showed no gap between the two clients that rules out chance."]),
].join(' ');
const folder = join(out, 'site-addon');
await mkdir(folder, { recursive: true });
await writeFile(join(folder, 'addon.json'), `${JSON.stringify({ addsTo: 'v2', campaign: 'measure-v2-spider-scrape', date: ranOn.at(-1), note, providers: [{ id: PROVIDER, name: 'Spider' }], rowIds: { [PROVIDER]: ROW }, tracks: { [TRACK]: `${TRACK}.json` }, sources: ['results/measure-v2-spider-scrape', `results/${RUN}`] }, null, 2)}\n`);
await writeFile(join(folder, `${TRACK}.json`), `${JSON.stringify(built, null, 2)}\n`);
log(`cache hits ${cache.hits + controlCache.hits}, misses ${cache.misses + controlCache.misses}; ${TRACK} ${ROW} ${mine.agent.successes}/${mine.agent.tasks} tier ${mine.tier}; posted ${postedRow.agent.successes}/${postedRow.agent.tasks}; flipped ${flips.length}`);
