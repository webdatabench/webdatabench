// The model-endpoint check for a later v2 run. The posted v2 campaign reached Claude Haiku 5.5 through an
// OpenAI-compatible proxy. A run that reaches it another way (scripts/model-shim.mjs) first reruns the model-alone
// control on the same core tasks (scripts/v2-spider.mjs <track> controls) and compares it with the posted control,
// wb-v2-controls-<track>-none-v1. The rule is the v3 fidelity rule (src/v3/fidelity.ts on the v3 add-on branch): for
// each track, the paired difference (this run minus the posted one, on the same tasks) has a 95% site-clustered
// bootstrap interval that contains 0. Provider rows are published only if every track passes.
//
//   node --experimental-strip-types scripts/v2-spider-fidelity.mjs [out.json]
import { readFile, writeFile } from 'node:fs/promises';
import { pairedGap } from '../measure/stats.ts';

const out = process.argv[2] ?? 'results/measure-v2-spider/fidelity.json';
const TRACKS = ['search', 'map', 'crawl'];
const RULE = "For each track, the paired difference in the model-alone control (this run minus the posted one, on the same core tasks) has a 95% site-clustered bootstrap interval containing 0.";
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const readLines = async path => (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
const outcomes = async (runId, ids) => {
  const rows = (await readLines(`results/${runId}/results.jsonl`)).filter(r => r.provider === 'none' && r.mode === 'agent' && ids.has(r.taskId));
  if (new Set(rows.map(r => r.taskId)).size !== rows.length) throw Error(`${runId} has two rows for one task`);
  return rows.map(r => ({ taskId: r.taskId, site: r.site, value: r.success ? 1 : 0, errors: r.errors ?? [], limitReason: r.limitReason ?? null }));
};

let modelBackend = null;
const controls = [];
for (const track of TRACKS) {
  const ids = new Set((await readJson(`results/campaign-v2/core-${track}.json`)).map(t => t.id));
  const ours = { runId: `wb-v2-controls-${track}-none-cli-v1` };
  const posted = { runId: `wb-v2-controls-${track}-none-v1` };
  const a = await outcomes(ours.runId, ids);
  const b = await outcomes(posted.runId, ids);
  if (a.length !== ids.size || b.length !== ids.size) throw Error(`${track}: ${a.length} rows here and ${b.length} posted, for ${ids.size} core tasks`);
  const wallet = await readJson(`results/campaign-v2/${ours.runId}-wallet.json`);
  modelBackend = wallet.find(w => w.modelBackend)?.modelBackend ?? modelBackend;
  const gap = pairedGap(a, b);
  const [low, high] = gap.ci;
  const byId = new Map(b.map(o => [o.taskId, o.value]));
  controls.push({
    track,
    ours: { ...ours, tasks: a.length, successes: a.filter(o => o.value === 1).length, errored: a.filter(o => o.errors.length || o.limitReason).map(o => o.taskId) },
    posted: { ...posted, tasks: b.length, successes: b.filter(o => o.value === 1).length },
    pairedTasks: gap.pairedTasks,
    difference: gap.difference,
    ci: gap.ci,
    // With no disagreement on any task the interval is [0, 0], which contains 0.
    withinInterval: gap.pairedTasks === ids.size && low !== null && high !== null && low <= 1e-12 && high >= -1e-12,
    disagreements: a.filter(o => o.value !== byId.get(o.taskId)).map(o => ({ taskId: o.taskId, ours: o.value === 1, posted: byId.get(o.taskId) === 1 })),
  });
}
const record = { pass: controls.every(c => c.withinInterval), modelBackend, postedBackend: 'openai-compatible-proxy', rule: RULE, controls };
await writeFile(out, `${JSON.stringify(record, null, 2)}\n`);
console.log(JSON.stringify({ pass: record.pass, controls: controls.map(c => ({ track: c.track, ours: `${c.ours.successes}/${c.ours.tasks}`, posted: `${c.posted.successes}/${c.posted.tasks}`, ci: c.ci, disagreements: c.disagreements.length })) }));
