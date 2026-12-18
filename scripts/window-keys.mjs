// Writes the opening or closing key set of a later run (measure/window-keys.ts, docs/MEASURE-v2.md "A later run is
// graded on the keys of its own window"). Run `open` right before the run's first provider call and `close` right after
// its last. Both resolve every task of the named tracks again from its recipe, with no cache, and write
// results/<campaign>/keys-<phase>.json. The run's record keeps the opening set's hash (scripts/v2-later-run.mjs).
//
//   node --experimental-strip-types scripts/window-keys.mjs open  --campaign <id> --tracks scrape,search [--core]
//   node --experimental-strip-types scripts/window-keys.mjs close --campaign <id> --tracks scrape,search [--core]
//
// Every fetch goes to a key's own source, through a forward proxy: HTTPS_PROXY and NODE_USE_ENV_PROXY=1 are required.
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { z } from 'zod';
import { taskSchema } from '../src/core/schema.ts';
import { describeKeySet, keySetHash, resolveKeySet } from '../measure/window-keys.ts';

const phase = z.enum(['open', 'close']).parse(process.argv[2]);
const option = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const campaign = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).parse(option('campaign'));
const tracks = z.array(z.enum(['scrape', 'search', 'map', 'crawl'])).min(1).parse((option('tracks') ?? '').split(',').filter(Boolean));
const coreOnly = process.argv.includes('--core');
const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
if (!proxy) throw Error('HTTPS_PROXY is required: key sources are read through a forward proxy, never directly');
if (process.env.NODE_USE_ENV_PROXY !== '1') throw Error('NODE_USE_ENV_PROXY must be 1, or fetch would ignore the proxy');

const repo = resolvePath(import.meta.dirname, '..');
const results = join(repo, 'results');
const out = join(results, campaign, `keys-${phase}.json`);
if (existsSync(out)) throw Error(`${out} exists. A key set is written once; start a new campaign id for a new run`);
if (phase === 'close' && !existsSync(join(results, campaign, 'keys-open.json'))) throw Error('No opening set for this campaign');
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const recipes = (await readJson(join(results, 'campaign-v2', 'banks', 'provenance.json'))).recipes;
const tasks = [];
for (const track of tracks) {
  const all = z.array(taskSchema).parse(await readJson(join(results, 'wb-v2-corrected', 'tasks', `${track}.json`)));
  const core = new Set((await readJson(join(results, 'campaign-v2', `core-${track}.json`))).map(t => t.id));
  tasks.push(...all.filter(t => !coreOnly || core.has(t.id)));
}

// The resolver caches responses under ./tasks/cache unless --refresh is on the command line, and it reads that flag
// when it loads. So the flag is set, the working directory is an empty temporary one, and only then is it loaded.
if (!process.argv.includes('--refresh')) process.argv.push('--refresh');
process.chdir(await mkdtemp(join(tmpdir(), 'wdb-keys-')));
const { resolve } = await import('../src/tasks/resolve.ts');
const { getJson } = await import('../src/tasks/io.ts');
// The resolver's own User-Agent names the upstream maintainer. A run by someone else must not use it.
const send = globalThis.fetch;
// A key source that drops a connection or rate-limits gets three more tries. The retry sits here because the resolver
// remembers a failed read for the life of the process. The last answer, good or bad, goes back to the resolver.
globalThis.fetch = async (input, init = {}) => {
  for (const wait of [5, 15, 40, null]) {
    const attempt = { ...init, signal: AbortSignal.timeout(120_000), headers: { ...init.headers, 'User-Agent': 'web-bench key window' } };
    try {
      const response = await send(input, attempt);
      if (wait === null || (response.status !== 429 && response.status < 500)) return response;
      await response.body?.cancel();
    } catch (error) { if (wait === null) throw error; }
    await new Promise(done => setTimeout(done, wait * 1000));
  }
};

/**
 * The release recipe refuses a release older than 14 days, a rule for picking fresh tasks when a campaign is made.
 * A later run reads the same endpoint without that rule and fills the same two fields (as scripts/v2-spider-drift.mjs).
 */
async function liveRelease(recipe, task) {
  const { data } = await getJson(`https://api.github.com/repos/${recipe.repo}/releases/latest`);
  if (typeof data?.tag_name !== 'string' || typeof data?.published_at !== 'string' || data.draft || data.prerelease) throw Error('No stable latest release');
  return { ...task, expected: task.expected.map(f => (f.name === 'tag' ? { ...f, accept: [data.tag_name] } : f.name === 'publishedDate' ? { ...f, value: data.published_at.slice(0, 10) } : f)) };
}
const resolver = async task => {
  const recipe = recipes[task.id];
  if (!recipe) throw Error('no recipe');
  try { return await resolve(recipe); }
  catch (error) {
    if (recipe.kind !== 'release' || !/No stable release in last 14 days/.test(String(error?.message))) throw error;
    return liveRelease(recipe, task);
  }
};

const set = await resolveKeySet({ tasks, resolver, phase, campaign, keysFrozen: '2026-10-19' });
const body = `${JSON.stringify(set, null, 2)}\n`;
await mkdir(join(results, campaign), { recursive: true });
await writeFile(out, body);
const d = describeKeySet(set, tasks.map(t => t.id));
console.log(JSON.stringify({ out: out.slice(repo.length + 1), sha256: keySetHash(body), at: set.at, tasks: d.tasks, live: d.live, moved: d.moved, keptFrozen: d.frozen.length }));
for (const f of d.frozen) process.stderr.write(`kept frozen ${f.taskId}: ${f.reason}\n`);
