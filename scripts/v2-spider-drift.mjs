// Spider's search, map and crawl runs came weeks after the v2 answer keys were frozen on 2026-10-19. A key can change
// in that time (a package ships a release, a docs section gains a page), which counts against the later run alone.
// For every Spider task that failed under the frozen rules, this resolves the task's recipe again from its live
// source, reports whether the key moved, and if so grades Spider's stored answer and responses against the live key.
// It never changes a score or a key; the frozen-rule numbers stay the headline. It follows scripts/v2-string-drift.mjs.
// Run from an empty directory, since recipe resolution caches under ./tasks/cache:
//   cd "$(mktemp -d)" && node --experimental-strip-types <worktree>/scripts/v2-spider-drift.mjs <worktree> --refresh
// For the later scrape run, which sits beside Spider's posted row, name the build, the run, the row's id in rows.jsonl
// and the posted row. Every task the two rows disagree on is then checked too, pass or miss:
//   ... --refresh --build measure-v2-spider-scrape --runs scrape=wb-v2-core-scrape-spider-v1 --row spider-20261215 --against spider
//
// Every fetch here goes to a key's own source. To send them through a forward proxy set HTTPS_PROXY and
// NODE_USE_ENV_PROXY=1; WDB_REQUIRE_PROXY=1 refuses to run without one.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from '../src/tasks/resolve.ts';
import { getJson } from '../src/tasks/io.ts';
import { gradeAnswer } from '../src/grade/index.ts';
import { gradeRetrieval } from '../measure/retrieval.ts';
import { outcomeSchema } from '../src/core/schema.ts';
const worktree = process.argv[2];
if (!worktree || !process.argv.includes('--refresh')) throw Error('Usage: v2-spider-drift.mjs <worktree> --refresh');
const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy;
if (!proxy && process.env.WDB_REQUIRE_PROXY === '1') throw Error('WDB_REQUIRE_PROXY=1 but neither HTTPS_PROXY nor HTTP_PROXY is set');
if (proxy && process.env.NODE_USE_ENV_PROXY !== '1') throw Error('A proxy is set but NODE_USE_ENV_PROXY is not 1, so fetch would go direct');
// The resolver's own User-Agent names the upstream maintainer. A check run by someone else must not use it.
const send = globalThis.fetch;
globalThis.fetch = (input, init = {}) => send(input, { ...init, headers: { ...init.headers, 'User-Agent': 'web-bench key drift check' } });

const results = join(worktree, 'results');
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const readLines = async path => (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
const option = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const build = option('build') ?? 'measure-v2-spider';
const rowId = option('row') ?? 'spider';
const against = option('against');
const runs = option('runs') ? Object.fromEntries(option('runs').split(',').map(pair => pair.split('='))) : { search: 'wb-v2-core-search-spider-v1', map: 'wb-v2-core-map-spider-v1', crawl: 'wb-v2-core-crawl-spider-v1' };
const recipes = (await readJson(join(results, 'campaign-v2', 'banks', 'provenance.json'))).recipes;
const allRows = await readLines(join(results, build, 'rows.jsonl'));
const rows = allRows.filter(r => r.provider === rowId && r.track in runs);
// With --against, a task the earlier row and this one disagree on is checked even where this one passed.
const earlier = new Map(against ? allRows.filter(r => r.provider === against && r.core && r.track in runs).map(r => [`${r.track} ${r.taskId}`, r.agent?.success ?? null]) : []);
const disagrees = r => earlier.has(`${r.track} ${r.taskId}`) && earlier.get(`${r.track} ${r.taskId}`) !== (r.agent?.success ?? null);

/**
 * The release recipe refuses a release older than 14 days, a rule for picking fresh tasks. Asked weeks later it would
 * refuse most repos, so the drift check reads the same endpoint without that rule and builds the same two fields.
 */
async function liveRelease(recipe, frozen) {
  const { data } = await getJson(`https://api.github.com/repos/${recipe.repo}/releases/latest`);
  if (typeof data?.tag_name !== 'string' || typeof data?.published_at !== 'string' || data.draft || data.prerelease) throw Error('No stable latest release');
  return frozen.expected.map(f => (f.name === 'tag' ? { ...f, accept: [data.tag_name] } : f.name === 'publishedDate' ? { ...f, value: data.published_at.slice(0, 10) } : f));
}

const report = { at: new Date().toISOString(), keysFrozen: '2026-10-19', checked: 0, drifted: 0, errors: 0, tasks: [] };
for (const [track, runId] of Object.entries(runs)) {
  const frozen = new Map((await readJson(join(results, 'campaign-v2', `test-${track}.json`))).map(t => [t.id, t]));
  const events = (await readLines(join(results, runId, 'calls.jsonl'))).filter(e => e.kind === 'provider' && e.mode === 'agent');
  for (const row of rows.filter(r => r.track === track && (r.retrieval === false || (r.core && r.agent && !r.agent.success) || disagrees(r)))) {
    const task = frozen.get(row.taskId);
    const recipe = recipes[row.taskId];
    const entry = { taskId: row.taskId, track, core: row.core, agentPass: row.agent?.success ?? null, retrievalPass: row.retrieval };
    report.checked++;
    try {
      let live;
      try { live = (await resolve(recipe)).expected; }
      catch (error) {
        if (recipe.kind !== 'release' || !/No stable release in last 14 days/.test(String(error?.message))) throw error;
        live = await liveRelease(recipe, task);
        entry.liveSource = 'the release recipe without its 14-day age rule';
      }
      entry.drifted = !isDeepStrictEqual(live, task.expected);
      if (entry.drifted) {
        report.drifted++;
        entry.frozen = task.expected; entry.live = live;
        if (row.agent) {
          const graded = gradeAnswer(live, Object.fromEntries(row.agent.fields.map(f => [f.name, f.got])));
          // Crawl's headline is the page list; its titles are reported on their own (docs/MEASURE-v2.md).
          const headline = track === 'crawl' ? graded.filter(f => live.some(e => e.name === f.name && e.kind === 'url-set')) : graded;
          entry.agentPassLive = headline.length > 0 && headline.every(f => f.pass);
        }
        const outcomes = await Promise.all(events.filter(e => e.taskId === row.taskId).map(async e => outcomeSchema.parse(JSON.parse(await readFile(join(results, e.privatePath), 'utf8')))));
        const graded = gradeRetrieval({ ...task, expected: live }, outcomes);
        entry.retrievalPassLive = graded.kind === 'graded' ? graded.pass : null;
      }
    } catch (error) { report.errors++; entry.error = error instanceof Error ? error.message.slice(0, 300) : String(error); }
    report.tasks.push(entry);
    process.stderr.write(`${entry.drifted ? 'DRIFT' : entry.error ? 'ERROR' : 'same '} ${row.taskId}\n`);
  }
}
await writeFile(join(results, build, 'drift.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ checked: report.checked, drifted: report.drifted, errors: report.errors }));
