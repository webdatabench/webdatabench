import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkPage, hasRow, hasValue, markdownLinks, visibleText, WINDOW_MS, windowAt } from './check.ts';
import worker from '../../fixtures/site/src/worker.ts';
import { renderedMarkdown, sourceHtml, sourceMarkdown } from './oracle.ts';
import { allPages, familyCounts, freshnessPages, pagesOf, PROBES, siteOf, type ProbeName, type ProbePage } from './pages.ts';
import { probeProviders, type ProbeProvider } from './providers.ts';
import { callPage, readCalls, runProbe, type CallRow, type Fetch } from './run.ts';
import { cachePairs, keptWindows, percentile, summarize } from './summary.ts';

const CAMPAIGN = '20261215a';
const T0 = 1_900_000 * WINDOW_MS;
const passes = (page: ProbePage, content: string, extracted: unknown = undefined, startedAtMs = T0): boolean => checkPage(page, { content, extracted, startedAtMs }).every(c => c.pass);
const pick = (probe: ProbeName, family: string): ProbePage => { const p = pagesOf(probe, CAMPAIGN).find(x => x.family === family); assert.ok(p); return p; };
const main = (page: ProbePage): string => sourceMarkdown(page, 'main');

test('page counts per family match the published summaries', async () => {
  for (const probe of PROBES) {
    const published = JSON.parse(await readFile(new URL(`../../site/src/data/provider-tracks/${probe}.json`, import.meta.url), 'utf8'));
    const families = Object.fromEntries(Object.entries<{ total: number }>(published.providers[0].families).map(([k, v]) => [k, v.total]));
    assert.deepEqual(familyCounts(pagesOf(probe, CAMPAIGN)), families, probe);
    assert.equal(pagesOf(probe, CAMPAIGN).length, published.tasks, probe);
  }
});
test('page ids are unique and no URL is shared between tracks', () => {
  const pages = allPages(CAMPAIGN);
  assert.equal(new Set(pages.map(p => p.id)).size, pages.length);
  const still = pages.filter(p => p.probe !== 'freshness');
  assert.equal(new Set(still.map(p => p.url)).size, still.length);
});

test('a new campaign keeps every family, path and count, and changes every seed and seeded answer', async () => {
  const first = allPages('20261215a'), second = allPages('20261215b');
  assert.deepEqual(second.map(p => [p.id.replace('20261215b', ''), p.probe, p.family, p.path, p.change]), first.map(p => [p.id.replace('20261215a', ''), p.probe, p.family, p.path, p.change]));
  const seeds = new Set(first.map(p => p.seed));
  for (const [i, page] of second.entries()) {
    assert.equal(seeds.has(page.seed), false, page.id);
    // A missing fax number is the same answer under every seed.
    if (page.probe === 'extraction' && page.family !== 'not-on-page') assert.notDeepEqual(page.extraction?.expected, first[i]?.extraction?.expected, page.id);
  }
  for (const probe of ['rendering', 'fidelity'] as const) for (const [i, page] of pagesOf(probe, '20261215b').entries()) {
    const before = pagesOf(probe, '20261215a')[i];
    assert.ok(before);
    assert.notDeepEqual(siteOf(page).special, siteOf(before).special, page.id);
  }
  // The first campaign's manifest arrives with its results. A tree without them has nothing to compare.
  const manifest = new URL('../../results/v3-probes-20261215-spider/manifest.json', import.meta.url);
  if (!existsSync(manifest)) return;
  const ran = JSON.parse(await readFile(manifest, 'utf8')) as { pagesSha256: string };
  assert.equal(createHash('sha256').update(JSON.stringify(first)).digest('hex'), ran.pagesSha256, 'the first campaign still names the pages it called');
});

test('every speed and fidelity page passes on its own source and fails on a blank or wrong page', () => {
  for (const page of [...pagesOf('speed', CAMPAIGN), ...pagesOf('fidelity', CAMPAIGN)]) {
    const misses = checkPage(page, { content: main(page), extracted: undefined, startedAtMs: T0 }).filter(c => !c.pass);
    assert.deepEqual(misses, [], page.id);
    assert.equal(passes(page, ''), false, page.id);
    assert.equal(passes(page, main({ ...page, seed: 'another-seed' })), false, page.id);
  }
});
test('only the boilerplate family asks for the page frame to be removed', () => {
  for (const page of [...pagesOf('speed', CAMPAIGN), ...pagesOf('fidelity', CAMPAIGN)]) assert.equal(passes(page, sourceMarkdown(page, 'whole-page')), page.family !== 'boilerplate', page.id);
});
test('speed: one wrong fact on any page type is a miss', () => {
  const broken: readonly [string, (page: ProbePage, md: string) => string][] = [
    ['product', (page, md) => md.replace(/accuracy \| /, 'accuracy | 1')],
    ['docs', (page, md) => md.replace('brew install', 'brew  reinstall')],
    ['blog', (page, md) => md.replace(', engineering', '')],
    ['pricing', (page, md) => md.replace('| 200 |', '| 20 |')],
    ['category', (page, md) => md.replace(/ USD\]/, ' EUR]')],
  ];
  for (const [family, damage] of broken) {
    const page = pick('speed', family), damaged = damage(page, main(page));
    assert.notEqual(damaged, main(page), family);
    assert.equal(passes(page, damaged), false, family);
  }
});

test('rendering: the value is absent from the first HTML, and passes only as visible text', () => {
  for (const page of pagesOf('rendering', CAMPAIGN)) {
    const value = siteOf(page).special[page.family as 'js'];
    assert.equal(sourceHtml(page, 0).includes(value), false, page.id);
    assert.equal(passes(page, sourceMarkdown(page, 'whole-page')), false, page.id);
    assert.equal(passes(page, `# Title\n\n## Service reference\n\n${value}\n`), true, page.id);
    assert.equal(passes(page, `${value}7`), false, page.id);
    assert.equal(passes(page, `[details](https://example.com/${value})`), false, page.id);
  }
});

test('rendering: every page passes on its rendered source, with the value the site itself serves', async () => {
  const LOGS = { prepare: () => ({ bind: () => ({ run: async () => ({}) }) }) };
  const serve = worker.fetch as unknown as (request: Request, env: { LOGS: typeof LOGS; LOG_TOKEN: string }) => Promise<Response>;
  for (const page of pagesOf('rendering', CAMPAIGN)) {
    const response = await serve(new Request(page.url.replace('/resources/', '/content/')), { LOGS, LOG_TOKEN: '' });
    assert.equal(response.status, 200, page.id);
    assert.deepEqual(checkPage(page, { content: renderedMarkdown(page, await response.text()), extracted: undefined, startedAtMs: T0 }).filter(c => !c.pass), [], page.id);
  }
});
test('fidelity: a good page passes in the other common Markdown styles too', () => {
  const styles: readonly [string, (md: string) => string][] = [
    ['underlined headings', md => md.replace(/^# (.+)$/gm, '$1\n=====').replace(/^## (.+)$/gm, '$1\n-----')],
    ['dash bullets and tilde fences', md => md.replace(/^\* /gm, '- ').replaceAll('```', '~~~')],
    ['tight, aligned tables', md => md.replace(/ --- /g, ':---').replace(/ \| /g, '|')],
    ['Windows line ends', md => md.replaceAll('\n', '\r\n')],
    ['no blank lines around blocks', md => md.replace(/\n{2,}/g, '\n')],
    ['the document title as a first line', md => `Title | Northstar Instruments\n\n${md}`],
    ['named code fences', md => md.replace(/```\n(?=brew|pip|winget)/g, '```bash\n')],
  ];
  for (const page of pagesOf('fidelity', CAMPAIGN)) for (const [name, style] of styles) {
    assert.deepEqual(checkPage(page, { content: style(main(page)), extracted: undefined, startedAtMs: T0 }).filter(c => !c.pass), [], `${page.id}: ${name}`);
  }
});

test('fidelity: tables, code blocks, steps, links, boilerplate, long pages and accents each fail when damaged', () => {
  const broken: readonly [string, (md: string) => string][] = [
    ['docs', md => md.replaceAll('```', '')],
    ['docs', md => md.replace('### Windows', '### Linux')],
    ['docs', md => md.replace('2. ', '* ')],
    ['docs', md => md.replace('# Device', 'Device')],
    ['product-table', md => md.replaceAll('|', ' ')],
    ['product-table', md => md.replace(/\| voltage.*\n/, '')],
    ['pricing-table', md => md.replace(/(\| Starter.*\n)(\| Team.*\n)/, '$2$1')],
    ['pricing-table', md => md.replaceAll('|', ' ')],
    ['links', md => md.replace(/\]\(https:\/\/[^/]+/, '](')],
    ['links', md => md.replace(/\[([^\]]+)\]\([^)]+\)/, '$1')],
    ['boilerplate', md => `${md}\nWe use essential cookies to remember preferences.`],
    ['boilerplate', md => `${md}\n[Store](https://example.com/store)`],
    ['deep-page', md => md.slice(0, md.length / 2)],
    ['deep-page', md => md.replace(/Deep archive reference.*\n/, '') + md.match(/Deep archive reference.*\n/)?.[0]],
    ['accents', md => md.replace('técnica', 'tecnica')],
    ['accents', md => md.replace('estación', 'estaciÃ³n')],
  ];
  for (const [family, damage] of broken) {
    const page = pick('fidelity', family), damaged = damage(main(page));
    assert.notEqual(damaged, main(page), family);
    assert.equal(passes(page, damaged), false, `${family}: ${damage}`);
  }
});
test('fidelity: a table passes with an empty header row', () => {
  const page = pick('fidelity', 'product-table');
  const rows = Object.entries(siteOf(page).products.find(p => p.path === page.path)?.specs ?? {});
  assert.equal(passes(page, `| | |\n| --- | --- |\n${rows.map(r => `| ${r.join(' | ')} |`).join('\n')}`), true);
});
test('text helpers: whole values, rows, links and escapes', () => {
  assert.equal(hasValue('price 129.50 USD', '29.50 USD'), false);
  assert.equal(hasValue('price 1.29 USD', '29 USD'), false);
  assert.equal(hasValue('costs 29.50 USD.', '29.50 USD'), true);
  assert.equal(hasRow('| Team | 70 USD/month | 200 |', ['Team', '70 USD/month', '200']), true);
  assert.equal(hasRow('Team costs 70 USD/month for 200', ['Team', '70 USD/month', '200']), false);
  assert.equal(visibleText('**pip** install northstar\\-tools==3.1.2 [docs](/x "t")'), 'pip install northstar-tools==3.1.2 docs');
  assert.deepEqual(markdownLinks('![i](/a.png) [A \\[b\\]](<https://x.test/c>)'), [{ text: 'A [b]', target: 'https://x.test/c' }]);
});

test('freshness: passes on the revision current when the call started', () => {
  const page = pick('freshness', 'revision'), now = windowAt(T0);
  assert.equal(passes(page, sourceMarkdown(page, 'main', now)), true);
  assert.equal(passes(page, sourceMarkdown(page, 'main', now - 1)), false);
  assert.equal(passes(page, 'Current service revision'), false);
});

test('extraction: every field must match with its type', () => {
  for (const page of pagesOf('extraction', CAMPAIGN)) {
    const right = page.extraction?.expected;
    assert.ok(right);
    assert.equal(passes(page, '', right), true, page.id);
    assert.equal(passes(page, '', { ...right, note: 'extra keys are ignored' }), true, page.id);
    for (const wrong of [undefined, null, {}, [right], JSON.stringify(right)]) assert.equal(passes(page, '', wrong), false, page.id);
    for (const key of Object.keys(right)) {
      const { [key]: _, ...without } = right;
      assert.equal(passes(page, '', without), false, `${page.id} without ${key}`);
      assert.equal(passes(page, '', { ...right, [key]: 'wrong' }), false, `${page.id} wrong ${key}`);
    }
  }
  const units = pick('extraction', 'units');
  assert.equal(passes(units, '', { ...units.extraction?.expected, weight_g: String(units.extraction?.expected.weight_g) }), false, 'a number sent as text is a miss');
  const pricing = pick('extraction', 'pricing-list');
  assert.equal(passes(pricing, '', { plans: (pricing.extraction?.expected.plans as unknown[]).toReversed() }), false, 'page order counts');
});
test('extraction: every expected value is on the source page', () => {
  for (const page of pagesOf('extraction', CAMPAIGN)) {
    const text = visibleText(main(page)).replaceAll(' | ', ' ');
    const leaves = (v: unknown): unknown[] => (Array.isArray(v) ? v.flatMap(leaves) : typeof v === 'object' && v !== null ? Object.values(v).flatMap(leaves) : [v]);
    for (const v of leaves(page.extraction?.expected)) if (typeof v === 'string' || typeof v === 'number') assert.ok(text.includes(String(v)), `${page.id}: ${v}`);
    if (page.family === 'not-on-page') assert.doesNotMatch(text, /fax/i);
  }
});

// ---------- Runner and summary, against a provider that exists only here ----------

const fake: ProbeProvider = {
  id: 'fake', origin: 'https://api.fake.test', key: 'PROBE_TEST_KEY', costBasis: 'reported', sources: [],
  request: ({ url, cache }) => ({ path: '/read', body: { url, cache } }),
  read: body => { const b = body as { content: string; extracted?: unknown; usd: number; error?: string }; return { content: b.content, extracted: b.extracted, usd: b.usd, failure: b.error ? { status: 403, message: b.error } : null }; },
  notOnAccount: (status, body) => (status === 402 && body.includes('no_plan') ? 'not on this plan' : null),
};
process.env.PROBE_TEST_KEY = 'probe-test-value';
const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const dirs = async () => { const root = await mkdtemp(join(tmpdir(), 'probes-')); return { dir: join(root, 'out'), privateDir: join(root, 'private') }; };
const note = { date: '', pages: '', checker: '', client: '' };

test('a run calls each page once, keeps hashes and no bodies, and refuses to call a page again', async () => {
  const where = await dirs(), pages = pagesOf('speed', CAMPAIGN), seen: string[] = [];
  const fetch: Fetch = async (_url, init) => {
    const { url } = JSON.parse(String(init.body)) as { url: string };
    seen.push(url);
    const page = pages.find(p => p.url === url);
    assert.ok(page);
    return seen.length === 1 ? reply({ error: 'key probe-test-value refused' }, 503) : seen.length === 2 ? reply({ content: '', usd: 0.001, error: 'blocked url' }) : reply({ content: main(page), usd: 0.001 });
  };
  await runProbe('speed', { provider: fake, campaign: CAMPAIGN, ...where, fetch });
  assert.deepEqual(seen, pages.map(p => p.url));
  const text = await readFile(join(where.dir, 'calls.jsonl'), 'utf8');
  assert.equal(text.includes('probe-test-value'), false);
  assert.equal(text.includes('Dependable measurements'), false);
  const rows = await readCalls(where.dir);
  assert.ok(rows.every(r => /^[0-9a-f]{64}$/.test(r.responseSha256 ?? '')));
  const summary = summarize('speed', CAMPAIGN, fake, rows, note);
  const row = summary.providers[0];
  assert.deepEqual([row?.calls, row?.ok, row?.pass, row?.errors], [30, 28, 28, { 'http-5xx': 1, blocked: 1 }]);
  assert.deepEqual(row?.families.product, { pass: 7, total: 9 });
  assert.ok(Math.abs((row?.usdPer1k ?? 0) - 29 / 30) < 1e-9);
  await assert.rejects(runProbe('speed', { provider: fake, campaign: CAMPAIGN, ...where, fetch }), /already called/);
  assert.throws(() => summarize('speed', CAMPAIGN, fake, rows.slice(1), note), /29 of 30/);
});
test('a timeout is an error and a miss', async () => {
  const fetch: Fetch = (_url, init) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
  const { row } = await callPage(pick('speed', 'pricing'), { provider: fake, campaign: CAMPAIGN, dir: '', privateDir: '', fetch, timeoutMs: 5 });
  assert.deepEqual([row.outcome, row.error, row.pass], ['error', 'timeout', false]);
});
test('a track the account has no plan for is left out after one call, not scored', async () => {
  const where = await dirs();
  await runProbe('extraction', { provider: fake, campaign: CAMPAIGN, ...where, fetch: async () => reply({ code: 'no_plan' }, 402) });
  const rows = await readCalls(where.dir), summary = summarize('extraction', CAMPAIGN, fake, rows, note);
  assert.equal(rows.length, 1);
  assert.deepEqual([summary.providers, summary.leftOut], [[], [{ provider: 'fake', reason: 'not on this plan' }]]);
});

/** Runs the freshness schedule on a clock that only moves when the runner waits or a call takes time. */
async function freshnessRun(serve: (args: { now: number; cache: string; url: string; call: number }) => { revision: number; ms: number }) {
  const where = await dirs();
  let now = T0 + 1000, call = 0;
  const fetch: Fetch = async (_url, init) => {
    const { url, cache } = JSON.parse(String(init.body)) as { url: string; cache: string };
    const { revision, ms } = serve({ now, cache, url, call: call++ });
    now += ms;
    return reply({ content: `Service revision: **${revision}**`, usd: 0 });
  };
  await runProbe('freshness', { provider: fake, campaign: CAMPAIGN, ...where, fetch, now: () => now, wait: async ms => { now += ms; } });
  return readCalls(where.dir);
}
test('freshness: a cache that keeps the first copy is stale by default and fresh with the cache off', async () => {
  const cached = new Map<string, number>();
  const rows = await freshnessRun(({ now, cache, url }) => {
    const live = windowAt(now);
    if (cache === 'matrix') return { revision: live, ms: 500 };
    if (!cached.has(url)) cached.set(url, live);
    return { revision: cached.get(url) ?? live, ms: 500 };
  });
  const summary = summarize('freshness', CAMPAIGN, fake, rows, note);
  assert.equal(summary.excludedWindows, 0);
  assert.deepEqual(summary.providers[0]?.freshness, { 'provider-default': { fresh: 0, stale: 3, other: 0, pairs: 3 }, matrix: { fresh: 3, stale: 0, other: 0, pairs: 3 } });
  assert.deepEqual([summary.providers[0]?.pass, summary.providers[0]?.calls], [9, 12]);
});
test('freshness: a failed first call makes its pair "other", and 12 calls fill three windows', async () => {
  const rows = await freshnessRun(({ now, call }) => ({ revision: call === 0 ? 1 : windowAt(now), ms: 500 }));
  assert.equal(rows.length, 12);
  assert.deepEqual(cachePairs(rows, 'provider-default'), { fresh: 2, stale: 0, other: 1, pairs: 3 });
});
test('freshness: a window with a call across the boundary is excluded and replaced', () => {
  const rows = [1, 2].flatMap(w => freshnessPages(w, CAMPAIGN).map((p): CallRow => ({
    id: p.id, provider: 'fake', probe: 'freshness', family: 'revision', url: p.url, setting: p.change?.setting ?? 'matrix', window: w, when: p.change?.when ?? null,
    startedAt: new Date(T0 + w * 10 * WINDOW_MS + (p.change?.when === 'after' ? WINDOW_MS : 0)).toISOString(), ms: 1, firstByteMs: 1, serverDate: null, httpStatus: 200, outcome: 'ok', error: null, errorMessage: null,
    usd: 0, responseSha256: null, responseBytes: 0, contentChars: 0, revision: 0, crossedBoundary: w === 1, checks: [], pass: true,
  })));
  const { kept, excluded } = keptWindows(rows);
  assert.deepEqual([new Set(kept.map(r => r.window)), excluded], [new Set([2]), 1]);
});
test('percentiles are nearest rank', () => {
  assert.equal(percentile([4, 1, 3, 2], 0.5), 2);
  assert.equal(percentile(Array.from({ length: 30 }, (_, i) => i + 1), 0.95), 29);
});

test('spider: requests and response reading follow its public docs', () => {
  const spider = probeProviders.spider;
  assert.ok(spider);
  const url = 'https://example.com/';
  assert.deepEqual(spider.request({ probe: 'speed', url, cache: 'provider-default' }), { path: '/scrape', body: { url, return_format: 'markdown', request: 'http' } });
  assert.deepEqual(spider.request({ probe: 'freshness', url, cache: 'provider-default' }).body, { url, return_format: 'markdown' });
  assert.deepEqual(spider.request({ probe: 'freshness', url, cache: 'matrix' }).body, { url, return_format: 'markdown', cache: false });
  assert.deepEqual(spider.read([{ content: '# A', status: 200, error: null, costs: { total_cost: 0.0001 }, metadata: { extracted_data: { a: 1 } } }]), { content: '# A', extracted: { a: 1 }, usd: 0.0001, failure: null });
  assert.deepEqual(spider.read([{ content: null, status: 403, error: 'refused', costs: null }]).failure, { status: 403, message: 'refused' });
  assert.equal(spider.notOnAccount(402, '{"code":"credits_required"}'), null);
  assert.match(spider.notOnAccount(402, '{"code":"ai_subscription_required"}') ?? '', /AI plan/);
});
