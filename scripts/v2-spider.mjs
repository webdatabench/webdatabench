// Runs Spider on the frozen v2 search, map and crawl core tasks with the same runBenchmark settings
// scripts/v2-campaign.mjs used for the original providers, the way scripts/v2-string.mjs added String. Spider had a
// v2 scrape row only, because its free wallet could not fund a bounded multi-page or search call in October. These
// runs came later, on a standard paid account, and never touch selected-runs.json or another provider's budget.
//
//   node --experimental-strip-types scripts/v2-spider.mjs <search|map|crawl|scrape> smoke|core
//   node --experimental-strip-types scripts/v2-spider.mjs <search|map|crawl|scrape> controls
//
// Scrape is a later run of a track Spider already has a posted row on (wb-v2-full-scrape-spider-v1, 2026-10-19). The
// posted run read the wallet before and after each call to cost it (SPIDER_METER_BALANCE=1), because it was the only
// user of its account. This run shares its account with other runs, so a wallet reading would charge it for their
// calls. It leaves the meter off and takes the cost each response reports.
//
// "controls" reruns the model-alone control on the same core tasks through the model endpoint in use, so its scores
// can be compared with the posted wb-v2-controls-<track>-none-v1 before any provider row is published
// (scripts/v2-spider-fidelity.mjs). The model endpoint is WDB_MODEL_BASE_URL (default http://127.0.0.1:8317) with
// ANTHROPIC_AUTH_TOKEN as its bearer token. The adapter (src/adapters/spider.ts) and its default lane are used as
// frozen on 2026-10-17. The wallet balance is read before and after each run for the spend reconciliation.
import { z } from 'zod';
import { taskSchema } from '../src/core/schema.ts';
import { runBenchmark } from '../src/run/index.ts';
import { bearer, Session } from '../src/adapters/http.ts';
import { root, read, save, config } from './v2-common.mjs';
if (process.env.WEB_BENCH_ENV_FILE) process.loadEnvFile(process.env.WEB_BENCH_ENV_FILE);
if (!process.env.ANTHROPIC_AUTH_TOKEN) throw Error('ANTHROPIC_AUTH_TOKEN is required');
const track = z.enum(['search', 'map', 'crawl', 'scrape']).parse(process.argv[2]);
const kind = z.enum(['smoke', 'core', 'controls']).parse(process.argv[3]);
const modelBaseUrl = process.env.WDB_MODEL_BASE_URL ?? 'http://127.0.0.1:8317';
// Reservations per call, set before any call was made. A reported cost replaces the reservation; where Spider reports
// none, the reservation stays as the recorded cost. Search: the frozen Spider scrape bound. Map: the bound String's
// 1,000-URL sitemap call used, which fits the task limit with room for a second call. Crawl: Firecrawl's crawl bound.
// Scrape: the bound frozen for Spider's posted scrape run (results/campaign-v2/config.json).
const bounds = { scrape: { maxCallUsd: config.bounds.scrape.spider, apiMaxUsd: 3 }, search: { maxCallUsd: 0.02, apiMaxUsd: 3 }, map: { maxCallUsd: 0.12, apiMaxUsd: 4 }, crawl: { maxCallUsd: 0.15, apiMaxUsd: 3 } }[track];
const core = z.array(taskSchema).parse(await read(`${root}/core-${track}.json`));
const tasks = kind === 'smoke' ? core.slice(0, 1) : core;
// A later run graded on the keys of its own window (measure/window-keys.ts) names its campaign. The opening key set must
// already exist, be under two hours old and cover every task; its hash goes in the wallet before the first call. The
// campaign id is also the run's revision, so each window has its own run folder.
const keyCampaign = process.env.WDB_KEY_CAMPAIGN ?? null;
if (keyCampaign && process.env.WEB_BENCH_REV && process.env.WEB_BENCH_REV !== keyCampaign) throw Error('WEB_BENCH_REV and WDB_KEY_CAMPAIGN differ');
let keys = null;
if (keyCampaign && kind === 'core') {
  const { readFile } = await import('node:fs/promises');
  const { keySetHash, keySetSchema } = await import('../measure/window-keys.ts');
  const body = await readFile(`results/${keyCampaign}/keys-open.json`, 'utf8');
  const open = keySetSchema.parse(JSON.parse(body));
  const age = Date.now() - Date.parse(open.at);
  if (open.campaign !== keyCampaign || open.phase !== 'open') throw Error('keys-open.json is not this campaign\'s opening set');
  if (!(age >= 0 && age < 2 * 3600_000)) throw Error(`The opening key set is ${Math.round(age / 60000)} minutes old; write a new campaign's set right before the run`);
  const missing = tasks.filter(t => !Object.hasOwn(open.tasks, t.id));
  if (missing.length) throw Error(`The opening key set lacks ${missing.length} ${track} tasks`);
  keys = { campaign: keyCampaign, openAt: open.at, openSha256: keySetHash(body) };
}
const rev = keyCampaign ?? process.env.WEB_BENCH_REV ?? 'v1';
const provider = kind === 'controls' ? 'none' : 'spider';
const runId = kind === 'controls' ? `wb-v2-controls-${track}-none-cli-${rev}` : `wb-v2-${kind}-${track}-spider-${rev}`;
const providerConfig = kind === 'controls'
  ? { none: { concurrency: 1, perSecond: 1, burst: 1, maxUsd: 30, apiMaxUsd: 0, maxCallUsd: 0 } }
  : { spider: { concurrency: 1, perSecond: 1, burst: 1, maxUsd: 30, apiMaxUsd: kind === 'smoke' ? 0.5 : bounds.apiMaxUsd, maxCallUsd: bounds.maxCallUsd } };
await save(`${root}/${runId}-config.json`, providerConfig);

/** How the model endpoint reaches the model: the shim names its backend, the upstream proxy does not. */
async function modelBackend() {
  const res = await fetch(`${modelBaseUrl}/v1/models`, { headers: { Authorization: `Bearer ${process.env.ANTHROPIC_AUTH_TOKEN}` }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw Error(`model endpoint HTTP ${res.status}`);
  return res.headers.get('x-model-shim-backend') ?? 'openai-compatible-proxy';
}
const credits = async () => (await new Session(AbortSignal.timeout(20_000)).json('https://api.spider.cloud/data/credits', z.object({ data: z.object({ credits: z.coerce.number() }) }), { headers: bearer('SPIDER_API_KEY') })).data.credits;

const walletPath = `${root}/${runId}-wallet.json`;
let wallet = [];
try { wallet = await read(walletPath); } catch (e) { if (e.code !== 'ENOENT') throw e; }
const note = async entry => { wallet.push({ at: new Date().toISOString(), ...entry }); await save(walletPath, wallet); };
const backend = await modelBackend();
if (kind !== 'controls') await note({ phase: 'before', modelBackend: backend, credits: await credits(), ...(keys ? { keys } : {}) });
process.env.SPIDER_AUTH_MODE = 'key';
delete process.env.SPIDER_METER_BALANCE;
process.env.WEB_BENCH_SMOKE = '1';
console.log(JSON.stringify({ runId, provider, track, tasks: tasks.length, modelBackend: backend, ...providerConfig[provider] }));
try {
  const result = await runBenchmark({ tasks, providers: [provider], lane: 'default', mode: kind === 'controls' ? 'agent' : 'both', client: 'mac-us-1', seed: config.seed, concurrency: 1, runId, providerConfig, modelBaseUrl });
  console.log(JSON.stringify({ ...result, modelBackend: backend }));
} finally {
  if (kind !== 'controls') await note({ phase: 'after', credits: await credits() });
  else await note({ phase: 'controls', modelBackend: backend });
}
