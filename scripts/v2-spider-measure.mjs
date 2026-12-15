// Measures Spider's later v2 runs (search, map, crawl) under docs/MEASURE-v2.md and adds them to the posted build,
// results/measure-v2-string. The stored responses of the other providers are not in this repository, so this build
// does not replay them. It measures Spider's rows with the same code (measure/retrieval.ts, measure/agent.ts,
// measure/aggregate.ts), takes every other provider's rows from the posted rows.jsonl as they are, and aggregates
// the two together. Before it writes anything it checks that aggregating the posted rows alone reproduces the posted
// summary, and that the model endpoint's controls matched the posted ones (scripts/v2-spider-fidelity.mjs).
//
//   node --experimental-strip-types scripts/v2-spider-measure.mjs            replay through the model endpoint, then report
//   node --experimental-strip-types scripts/v2-spider-measure.mjs --report   cached replays only, no network at all
//   ... --tracks=map,crawl                                                 only these tracks, to read early numbers
//
// The model endpoint is WDB_MODEL_BASE_URL (default http://127.0.0.1:8317). Replays are cached by request hash under
// results/raw-private/measure-v2-spider/model, so the report stage is offline and repeatable. drift.json and
// reconciliation.json, when present, are read into REPORT.md (scripts/v2-spider-drift.mjs, v2-spider-reconcile.mjs).
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { outcomeSchema, taskSchema } from '../src/core/schema.ts';
import { ModelClient } from '../src/model/index.ts';
import { installReplayNetworkGuard } from '../src/run/replay.ts';
import { aggregate, titleFidelity } from '../measure/aggregate.ts';
import { ModelCache, replayableCalls, replayTask } from '../measure/agent.ts';
import { gradeRetrieval } from '../measure/retrieval.ts';
import { renderOutcome } from '../measure/render.ts';
import { writeReport } from '../measure/report.ts';

const PROVIDER = 'spider';
// A build of fewer tracks (--tracks map,crawl) is for reading early numbers; the published build holds all three.
const only = process.argv.find(a => a.startsWith('--tracks='))?.slice(9).split(',');
const TRACKS = ['search', 'map', 'crawl'].filter(t => !only || only.includes(t));
const RUNS = Object.fromEntries(TRACKS.map(t => [t, `wb-v2-core-${t}-${PROVIDER}-v1`]));
const results = 'results';
const base = join(results, 'measure-v2-string');
const out = join(results, 'measure-v2-spider');
const reportOnly = process.argv.includes('--report');
const modelBaseUrl = process.env.WDB_MODEL_BASE_URL ?? 'http://127.0.0.1:8317';

const sha256 = body => createHash('sha256').update(body).digest('hex');
const sourceHashes = {};
const hashed = async path => { const body = await readFile(join(results, path)); sourceHashes[path] = sha256(body); return body.toString(); };
const lines = text => text.split('\n').filter(Boolean).map(line => JSON.parse(line));
const log = s => process.stderr.write(`${s}\n`);

// ---------- Inputs ----------

const baseSummary = JSON.parse(await hashed('measure-v2-string/summary.json'));
const baseRows = lines(await hashed('measure-v2-string/rows.jsonl'));
const fidelity = JSON.parse(await hashed('measure-v2-spider/fidelity.json'));
// What Spider's request log charged for each call whose response reported no cost (scripts/v2-spider-reconcile.mjs).
// The harness keeps its reservation as the cost of such a call, for every provider, and so does this build. The log
// charge is only printed beside it in the report.
const reconciled = existsSync(join(results, 'measure-v2-spider', 'reconciliation.json')) ? JSON.parse(await hashed('measure-v2-spider/reconciliation.json')) : null;
const charged = new Map((reconciled?.unreported ?? []).map(u => [u.callId, u]));
const bounds = { search: 0.02, map: 0.12, crawl: 0.15 };
const costBasis = Object.fromEntries(TRACKS.map(t => [t, { reportedCalls: 0, requestLogCalls: 0, reservedCalls: 0, reservedUsd: 0, requestLogUsd: 0 }]));

const inputs = {};
for (const track of TRACKS) {
  const tasks = z.array(taskSchema).parse(JSON.parse(await hashed(`wb-v2-corrected/tasks/${track}.json`)));
  const retained = new Set(tasks.map(t => t.id));
  const core = JSON.parse(await hashed(`campaign-v2/core-${track}.json`)).map(t => t.id).filter(id => retained.has(id));
  const posted = baseSummary.tracks.find(t => t.track === track);
  const none = lines(await hashed(`wb-v2-controls-${track}-none-v1/results.jsonl`)).filter(r => r.mode === 'agent');
  inputs[track] = {
    tasks: new Map(tasks.map(t => [t.id, t])),
    core,
    full: tasks.map(t => t.id),
    coreProviders: posted.providers.map(p => p.provider),
    fullProviders: posted.full.map(f => f.provider),
    none: new Map(none.map(r => [r.taskId, r.success])),
  };
}

/** Spider's stored agent calls for one track, by task, in call order. Each response is checked against its hash. */
async function attempts(track) {
  const runId = RUNS[track];
  const byTask = new Map();
  for (const e of lines(await hashed(`${runId}/calls.jsonl`))) {
    if (e.kind !== 'provider' || e.mode !== 'agent') continue;
    if (e.provider !== PROVIDER) throw Error(`${runId} holds a call for ${e.provider}`);
    if (!e.privatePath.startsWith(`raw-private/${runId}/`) || e.privatePath.includes('..')) throw Error(`Invalid private path for ${runId}`);
    byTask.set(e.taskId, [...(byTask.get(e.taskId) ?? []), e]);
  }
  const load = async e => {
    const body = await readFile(join(results, e.privatePath));
    if (sha256(body) !== e.responseHash) throw Error(`Stored response hash mismatch: ${e.privatePath}`);
    const outcome = outcomeSchema.parse(JSON.parse(body.toString()));
    const basis = costBasis[track];
    if (outcome.billing.basis === 'reported') { basis.reportedCalls++; return { outcome, args: e.request }; }
    const row = charged.get(e.callId);
    if (!row) { basis.reservedCalls++; return { outcome, args: e.request }; }
    basis.requestLogCalls++; basis.reservedUsd += outcome.billing.usd; basis.requestLogUsd += row.usd;
    return { outcome, args: e.request };
  };
  return { byTask, load };
}

// ---------- Spider's rows ----------

const networkLog = [];
const modelEndpoint = `${modelBaseUrl}/v1/chat/completions`;
const originalFetch = globalThis.fetch;
let restore;
let client = null;
if (reportOnly) {
  globalThis.fetch = async input => { networkLog.push({ kind: 'blocked-network-dispatch', endpoint: String(input instanceof Request ? input.url : input) }); throw Error('Network forbidden in the report stage'); };
  restore = () => { globalThis.fetch = originalFetch; };
} else {
  if (!fidelity.pass) throw Error('The model endpoint check failed; no replay is run and nothing is published');
  restore = installReplayNetworkGuard(async e => { networkLog.push(e); }, modelEndpoint);
  client = new ModelClient({ baseUrl: modelBaseUrl });
}

const cache = new ModelCache({ dir: join(results, 'raw-private', 'measure-v2-spider', 'model'), client });
const rows = [];
/** What the report says about each task Spider missed. Messages come from the adapter's own redacted error text. */
const detail = new Map();
try {
  for (const track of TRACKS) {
    const t = inputs[track];
    const { byTask, load } = await attempts(track);
    for (const id of t.core) {
      const task = t.tasks.get(id);
      const events = byTask.get(id) ?? [];
      if (!events.length) throw Error(`No stored first call for core ${track} ${PROVIDER} ${id}`);
      const all = await Promise.all(events.map(load));
      const first = all[0].outcome;
      const rendered = renderOutcome(first);
      const calls = replayableCalls(all);
      const retrieval = gradeRetrieval(task, calls.map(c => c.outcome));
      const agent = await replayTask({ task, calls, cache });
      const { answer, ...publicAgent } = agent;
      void answer;
      rows.push({
        track, provider: PROVIDER, taskId: id, site: task.site, family: task.family, core: true,
        retrieval: retrieval.kind === 'graded' ? retrieval.pass : null,
        firstCallOk: first.kind === 'ok',
        bytes: Buffer.byteLength(rendered, 'utf8'),
        answerOffset: null, coverage: null, noise: null,
        titles: track === 'crawl' ? titleFidelity(task, first) : null,
        agent: publicAgent,
      });
      detail.set(id, {
        calls: all.map(c => (c.outcome.kind === 'ok'
          ? { ok: true, items: c.outcome.data.track === 'search' ? c.outcome.data.hits.length : c.outcome.data.track === 'map' ? c.outcome.data.urls.length : c.outcome.data.track === 'crawl' ? c.outcome.data.pages.length : 1 }
          : { ok: false, error: c.outcome.error, status: c.outcome.status, message: c.outcome.message, args: c.args })),
      });
      log(`${agent.success ? 'pass' : 'MISS'} ${track} ${id}`);
    }
  }
} finally {
  restore();
}
const blocked = networkLog.filter(e => e.kind === 'blocked-network-dispatch');

// ---------- The posted build, reproduced, then with Spider ----------

const control = [];
const without = aggregate(inputs, { rows: baseRows, control }, TRACKS);
const notReproduced = TRACKS.filter((track, i) => !isDeepStrictEqual(JSON.parse(JSON.stringify(without[i])), baseSummary.tracks.find(t => t.track === track)));
for (const track of TRACKS) inputs[track] = { ...inputs[track], coreProviders: [...inputs[track].coreProviders, PROVIDER] };
const withSpider = JSON.parse(JSON.stringify(aggregate(inputs, { rows: [...baseRows, ...rows], control }, TRACKS)));

/** Every posted provider's entry must be the posted entry. Only its tier may move, and only if the leader moved. */
const changes = [];
for (const t of withSpider) {
  const posted = baseSummary.tracks.find(p => p.track === t.track);
  for (const p of posted.providers) {
    const now = t.providers.find(x => x.provider === p.provider);
    const { tier: tierBefore, ...before } = p;
    const { tier: tierNow, ...after } = now ?? {};
    if (!isDeepStrictEqual(before, after)) changes.push({ track: t.track, provider: p.provider, what: 'numbers' });
    else if (tierBefore !== tierNow) changes.push({ track: t.track, provider: p.provider, what: 'tier', before: tierBefore, now: tierNow });
  }
  if (!isDeepStrictEqual(posted.controls, t.controls) || !isDeepStrictEqual(posted.full, t.full)) changes.push({ track: t.track, provider: null, what: 'controls or full sets' });
  if (posted.leader !== t.leader) changes.push({ track: t.track, provider: t.leader, what: 'leader', before: posted.leader, now: t.leader });
}
const numbersChanged = changes.filter(c => c.what === 'numbers' || c.what === 'controls or full sets');

const gates = [
  ...baseSummary.gates.map(g => ({ ...g, name: `Posted build: ${g.name}` })),
  { name: 'Model endpoint: model-alone controls match the posted controls', pass: fidelity.pass === true, detail: fidelity.controls.map(c => `${c.track} ${c.ours.successes}/${c.ours.tasks} against ${c.posted.successes}/${c.posted.tasks}`).join('; ') },
  { name: 'The posted rows alone reproduce the posted search, map and crawl tables', pass: notReproduced.length === 0, detail: notReproduced.length ? notReproduced.join(', ') : `${baseRows.length} posted rows` },
  { name: "No other provider's score, interval, cost or time changed", pass: numbersChanged.length === 0, detail: numbersChanged.length ? JSON.stringify(numbersChanged) : `${changes.length} tier or leader changes` },
  { name: 'No provider or other non-model network attempt', pass: blocked.length === 0, detail: `${blocked.length} blocked, ${networkLog.length - blocked.length} model calls` },
];
const failed = gates.filter(g => !g.pass);
if (failed.length) {
  log(`build failed, nothing written: ${failed.map(g => `${g.name}: ${g.detail}`).join('; ')}`);
  process.exit(1);
}

// ---------- Output ----------

const readOptional = async name => (existsSync(join(out, name)) ? JSON.parse(await readFile(join(out, name), 'utf8')) : null);
const drift = await readOptional('drift.json');
const reconciliation = await readOptional('reconciliation.json');
const wallets = Object.fromEntries(await Promise.all(TRACKS.map(async t => [t, JSON.parse(await readFile(join(results, 'campaign-v2', `${RUNS[t]}-wallet.json`), 'utf8'))])));
const ranOn = [...new Set(Object.values(wallets).flatMap(w => w.map(e => e.at.slice(0, 10))))].sort();

const tracks = baseSummary.tracks.map(t => withSpider.find(w => w.track === t.track) ?? t);
const summary = {
  version: 3,
  source: 'results/measure-v2-string with Spider search, map and crawl added, measured under docs/MEASURE-v2.md',
  model: baseSummary.model,
  gates,
  referencePages: baseSummary.referencePages,
  sourceHashes,
  addon: {
    provider: PROVIDER,
    runs: RUNS,
    ranOn,
    keysFrozen: '2026-10-19',
    postedBuild: 'results/measure-v2-string',
    modelBackend: fidelity.modelBackend,
    fidelity: { pass: fidelity.pass, rule: fidelity.rule },
    costBasis,
    changes,
  },
  tracks,
};
await mkdir(out, { recursive: true });
await writeFile(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
await writeFile(join(out, 'rows.jsonl'), `${[...baseRows, ...rows].map(r => JSON.stringify(r)).join('\n')}\n`);

const pct = v => `${Math.round(v * 100)}%`;
const answerOf = r => r.agent.fields.map(f => `${f.name}: ${f.pass ? 'right' : f.got === null || f.got === undefined ? 'no answer' : Array.isArray(f.got) ? `${f.got.length} items, wrong` : `\`${String(f.got).slice(0, 80)}\``}`).join('; ');
const callText = c => (c.ok ? `ok, ${c.items} ${c.items === 1 ? 'item' : 'items'}` : `${c.error}${c.status === null || c.status === undefined ? '' : ` ${c.status}`}: ${c.message}`);
const after = [`## Spider, a later run`, ''];
after.push(
  `Spider ran scrape only in the posted campaign, because its free wallet could not fund a bounded search, map or crawl call. Web Data Bench ran those three tracks on ${ranOn.join(' and ')}, on the same frozen core tasks, with the same harness, agent prompt, limits and default lane. The adapter and its settings are the ones frozen on 2026-10-17. The keys are the ones frozen on 2026-10-19.`,
  '',
  `No other provider was called again. Every other row above is the posted row from results/measure-v2-string, and the build checks that none of their numbers moved.${changes.some(c => c.what === 'leader') ? ` The leader changed on ${changes.filter(c => c.what === 'leader').map(c => c.track).join(' and ')}, so gaps on that track are measured against the new leader.` : ''}${changes.some(c => c.what === 'tier') ? ` Tier changes that follow from it: ${changes.filter(c => c.what === 'tier').map(c => `${c.provider} on ${c.track}, ${c.before} to ${c.now}`).join('; ')}.` : ''}`,
  '',
  '### Model endpoint',
  '',
  `The posted runs reached Claude Haiku 5.5 through an OpenAI-compatible proxy. This run reached it through the Claude Code CLI (scripts/model-shim.mjs, backend ${fidelity.modelBackend}). The CLI sends no temperature, and tool names reach the model with an \`mcp__tools__\` prefix. Before any Spider call, the model-alone control was run again on the same core tasks and compared with the posted control. ${fidelity.rule}`,
  '',
  '| Track | Posted control | This endpoint | Tasks that differ | Paired difference | 95% interval | Within |',
  '|---|---|---|---|---|---|---|',
  ...fidelity.controls.map(c => `| ${c.track} | ${c.posted.successes}/${c.posted.tasks} | ${c.ours.successes}/${c.ours.tasks} | ${c.disagreements.length} | ${Math.round((c.difference ?? 0) * 100)} | ${Math.round(c.ci[0] * 100)} to ${Math.round(c.ci[1] * 100)} | ${c.withinInterval ? 'yes' : 'no'} |`),
  '',
);
for (const track of TRACKS) {
  const mine = rows.filter(r => r.track === track);
  const p = withSpider.find(t => t.track === track).providers.find(x => x.provider === PROVIDER);
  const missed = mine.filter(r => !r.agent.success || r.retrieval === false);
  after.push(`### Spider on ${track}`, '', `Agent ${p.agent.successes}/${p.agent.tasks} (${pct(p.agent.rate)}). Answer in response ${p.retrieval.successes}/${p.retrieval.tasks}.`, '');
  const failedCalls = mine.flatMap(r => detail.get(r.taskId).calls.map((c, i) => ({ taskId: r.taskId, n: i + 1, pass: r.agent.success, ...c })).filter(c => !c.ok));
  if (failedCalls.length) after.push(`${failedCalls.length} of Spider's ${mine.reduce((n, r) => n + detail.get(r.taskId).calls.length, 0)} ${track} calls failed. Each is counted as it came back:`, '', ...failedCalls.map(c => `- ${c.taskId}, call ${c.n}: ${callText(c)}. \`${JSON.stringify(c.args)}\`. The agent ${c.pass ? 'still finished' : 'missed'} the task.`), '');
  else after.push(`None of Spider's ${mine.reduce((n, r) => n + detail.get(r.taskId).calls.length, 0)} ${track} calls failed.`, '');
  const basis = costBasis[track];
  if (basis.requestLogCalls || basis.reservedCalls) {
    const atLog = p.agent.successes ? (mine.reduce((s, r) => s + r.agent.providerUsd + r.agent.modelUsd, 0) - basis.reservedUsd + basis.requestLogUsd) / p.agent.successes : null;
    after.push(`Spider's ${track} responses report no cost. When a response reports none, the harness keeps the reservation set before the call as its cost, for every provider. So the cost per finished task above, ${p.costPerSuccessUsd === null ? 'n/a' : `${(p.costPerSuccessUsd * 100).toFixed(2)}¢`}, counts ${basis.requestLogCalls + basis.reservedCalls} ${track} calls at ${(bounds[track] ?? 0).toFixed(2)} USD each. Spider's request log charged ${basis.requestLogUsd.toFixed(4)} USD for ${basis.requestLogCalls} of them (reconciliation.json). At that charge the cost per finished task would be ${atLog === null ? 'n/a' : `${(atLog * 100).toFixed(2)}¢`}. The table keeps the reservation figure, because that is the rule the posted rows were costed by.`, '');
  }
  if (track === 'crawl' && p.titles) after.push(`Spider returned a native page title on ${p.titles.returnedWithTitle} of ${p.titles.expected} expected pages. The frozen adapter forwards none, so the agent had no title line to copy and the \`records\` field failed on every task. Titles do not decide the crawl score, but this is a real gap beside Firecrawl and Scrapfly, which returned all ${p.titles.expected}.`, '');
  if (!missed.length) { after.push('No task was missed.', ''); continue; }
  after.push('| Task | Agent | Answer in response | Calls Spider answered | Agent answered | Key moved since the freeze |', '|---|---|---|---|---|---|');
  for (const r of missed) {
    const d = drift?.tasks.find(x => x.taskId === r.taskId);
    const moved = !drift ? 'not checked yet' : !d ? 'not checked' : d.error ? `could not be checked: ${d.error}` : d.drifted ? `yes${d.agentPassLive === true ? ', and the answer matches the live key' : d.agentPassLive === false ? ', and the answer does not match the live key' : ''}` : 'no';
    after.push(`| ${r.taskId} | ${r.agent.success ? 'pass' : 'miss'} | ${r.retrieval === null ? 'n/a' : r.retrieval ? 'yes' : 'no'} | ${detail.get(r.taskId).calls.map(callText).join('<br>')} | ${answerOf(r)} | ${moved} |`);
  }
  after.push('');
}
if (drift) {
  const core = drift.tasks.filter(t => t.agentPass === false);
  const live = core.filter(t => t.drifted && t.agentPassLive === true);
  after.push('### Keys that moved', '', `Keys froze on ${drift.keysFrozen} and Spider ran ${ranOn.join(' and ')}. drift.json resolves the key of every task Spider missed again from its live source, checked ${drift.at.slice(0, 10)}: ${drift.checked} checked, ${drift.drifted} moved, ${drift.errors} could not be checked. The frozen-key scores above are the headline. Against the live keys, ${live.length} of Spider's ${core.length} missed agent tasks would pass: ${TRACKS.map(t => `${t} ${live.filter(x => x.track === t).length}`).join(', ')}.`, '');
}
if (reconciliation) after.push('### Spend', '', reconciliation.summary, '');
// The folder the site reads for a later run on v2 tracks (site/src/data/campaigns/README.md). Copy it to
// site/src/data/addons/v2-spider/ and run `bun run data` in site/.
if (!only) {
  const day = iso => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const missedAgent = drift ? drift.tasks.filter(t => t.agentPass === false) : [];
  const moved = missedAgent.filter(t => t.drifted);
  const note = [
    `Web Data Bench ran it on ${ranOn.map(day).join(' and ')}, on the same frozen tasks with the same harness and grader, against the keys frozen on ${day(summary.addon.keysFrozen)}.`,
    'In the first run Spider ran scrape only.',
    ...(drift && missedAgent.length ? [`On ${moved.length} of the ${missedAgent.length} tasks it missed across search, map and crawl, the answer had changed since the keys were frozen, and on ${moved.filter(t => t.agentPassLive === true).length} of those its answer matches the new one.`] : []),
    ...(fidelity.modelBackend === fidelity.postedBackend ? [] : ["The agent's model was reached through a different client. The control tasks showed no gap between the two clients that rules out chance."]),
  ].join(' ');
  const of = t => withSpider.find(w => w.track === t).providers.find(x => x.provider === PROVIDER);
  const cents = usd => `${(usd * 100).toFixed(2)}¢`;
  const notes = {};
  for (const t of TRACKS) {
    const basis = costBasis[t];
    const p = of(t);
    const mine = rows.filter(r => r.track === t);
    if (basis.requestLogCalls && p.agent.successes) notes[t] = [`Spider's ${t} responses report no cost, so each call is counted at the ${bounds[t].toFixed(2)} USD reserved for it, the rule for every provider. Spider's own request log charged less: at that charge its cost per finished task would be ${cents((mine.reduce((s, r) => s + r.agent.providerUsd + r.agent.modelUsd, 0) - basis.reservedUsd + basis.requestLogUsd) / p.agent.successes)}, not ${cents(p.costPerSuccessUsd)}.`];
    if (t === 'crawl' && p.titles && p.titles.returnedWithTitle < p.titles.expected) notes[t] = [...(notes[t] ?? []), `Spider returned a native page title on ${p.titles.returnedWithTitle} of ${p.titles.expected} expected pages.`];
  }
  const folder = join(out, 'site-addon');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'addon.json'), `${JSON.stringify({ addsTo: 'v2', campaign: 'measure-v2-spider', date: ranOn.at(-1), note, providers: [{ id: PROVIDER, name: 'Spider' }], tracks: Object.fromEntries(TRACKS.map(t => [t, `${t}.json`])), notes, sources: ['results/measure-v2-spider', ...Object.values(RUNS).map(r => `results/${r}`)] }, null, 2)}\n`);
  for (const t of TRACKS) await writeFile(join(folder, `${t}.json`), `${JSON.stringify(withSpider.find(w => w.track === t), null, 2)}\n`);
}
const intro = ['# v2, re-measured, with Spider on search, map and crawl', '', 'The scrape, search, map and crawl tables below are the posted build (results/measure-v2-string) with one provider added on three tracks. Spider\'s search, map and crawl rows are a later run. Everything else comes from the stored v2 provider responses under docs/MEASURE-v2.md, and no other provider was called again. The gates named "Posted build" are the posted build\'s own.', ''];
await writeReport({ summary, out, intro, after });
log(`cache hits ${cache.hits}, misses ${cache.misses}; ${TRACKS.map(t => { const p = withSpider.find(x => x.track === t).providers.find(x => x.provider === PROVIDER); return `${t} ${p.agent.successes}/${p.agent.tasks} tier ${p.tier}`; }).join('; ')}`);
