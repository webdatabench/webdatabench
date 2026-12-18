// Fetches today's reference text for the v2 scrape pages, for a later scrape run's page coverage, noise ratio and
// correct-page control (docs/MEASURE-v2.md, Inputs). The posted build used copies fetched on 2026-10-20, which are not
// in this repository and would not describe the pages a later run saw. This fetches each page once with
// measure/coverage.ts, the same plain GET and text extraction, at most one request per second per host, respecting
// robots.txt. It covers every scrape task on a site the core set uses, because the boilerplate rule compares a page
// with the other pages of its site.
//
//   node --experimental-strip-types scripts/v2-spider-scrape-reference.mjs
//
// To send the fetches through a forward proxy set HTTPS_PROXY and NODE_USE_ENV_PROXY=1; WDB_REQUIRE_PROXY=1 refuses to
// run without one. Copies go under results/raw-private/, never into the repository.
import { readFile } from 'node:fs/promises';
import { reference } from '../measure/coverage.ts';

const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy;
if (!proxy && process.env.WDB_REQUIRE_PROXY === '1') throw Error('WDB_REQUIRE_PROXY=1 but neither HTTPS_PROXY nor HTTP_PROXY is set');
if (proxy && process.env.NODE_USE_ENV_PROXY !== '1') throw Error('A proxy is set but NODE_USE_ENV_PROXY is not 1, so fetch would go direct');
// A later run under its own key window (scripts/v2-later-measure.mjs) fetches its own copies, on its own day.
const dir = process.env.WDB_KEY_CAMPAIGN ? `results/raw-private/measure-v2-spider-${process.env.WDB_KEY_CAMPAIGN}/reference` : 'results/raw-private/measure-v2-spider-scrape/reference';
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const tasks = await readJson('results/wb-v2-corrected/tasks/scrape.json');
const core = new Set((await readJson('results/campaign-v2/core-scrape.json')).map(t => t.id));
const sites = new Set(tasks.filter(t => core.has(t.id)).map(t => t.site));
// Core pages first, so the control and the answer check can start before the siblings finish.
const wanted = tasks.filter(t => sites.has(t.site) && t.source.kind !== 'fixture').sort((a, b) => Number(core.has(b.id)) - Number(core.has(a.id)));
const byHost = Map.groupBy(wanted, t => t.site);
let ok = 0;
let failed = 0;
// One worker per host keeps the one-request-per-second rule and lets hosts run side by side.
await Promise.all([...byHost.values()].map(async list => {
  for (const t of list) {
    try { const r = await reference({ url: t.input.url, dir, fetchMissing: true }); if (r?.status === 200) ok++; else failed++; }
    catch (error) { failed++; process.stderr.write(`${t.id}: ${error instanceof Error ? error.message.slice(0, 120) : error}\n`); }
  }
}));
console.log(JSON.stringify({ pages: wanted.length, fetched200: ok, other: failed }));
