import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Adapter, ToolOutcome } from '../core/types.ts';
import { ANSWER_MODEL } from '../model/index.ts';
import { callsFor, capture, extractionMessages, firstH1, guard, installCapture, liveConfigSchema, parseAnswer, readLedger, readRows, runExtraction, runWave, spentSoFar, telemetryOf, walletUsed, type LedgerEvent, type LiveConfig, rawRowsPath } from './live.ts';
import { wilson } from './live-summary.ts';
import { manifestSchema, outcomeRowSchema, type ExpansionTask, type Manifest } from './schema.ts';
import { verifyRenderedField } from './verify.ts';

const doc = (id: string): ExpansionTask => ({ kind: 'markdown-structure', id, site: 'x.test', url: `https://x.test/${id}`, expectedH1: 'Hello', documentTitle: 'Hello - X', instruction: 'h1', live: { kind: 'fixture', path: 'test' }, signals: ['hello'], evidence: null });
const api = (id: string): ExpansionTask => ({ kind: 'api-fetch', id, site: 'x.test', shape: 'rest-object', url: `https://x.test/${id}.json`, expectStatus: 200, instruction: 'raw', live: { kind: 'fixture', path: 'test' }, assertions: [{ path: ['a'], type: 'number', check: { kind: 'present' }, why: 'a' }] });
function manifest(tasks: ExpansionTask[], providers: string[]): Manifest {
  return manifestSchema.parse({ formatVersion: 1, version: 'v2.1', tasks, cohort: { kind: 'expected', units: tasks.flatMap(t => providers.flatMap(provider => (['default', 'tuned'] as const).flatMap(lane => [
    { taskId: t.id, provider, lane, evaluation: { kind: 'raw' } },
    ...(t.kind === 'markdown-structure' ? [{ taskId: t.id, provider, lane, evaluation: { kind: 'agent', model: ANSWER_MODEL } }] : []),
  ]))) } });
}
const config = (over: Partial<LiveConfig> = {}): LiveConfig => liveConfigSchema.parse({
  campaignId: 'v21-pilot-20261030', manifestSha256: '0'.repeat(64), model: ANSWER_MODEL, timeoutMs: 1000, maxConcurrentProviders: 2,
  capUsd: { providers: 1, model: 1, total: 2 }, env: { WEB_BENCH_JINA_TOKEN_BUDGET: '15000' }, declaredNotRun: [],
  providers: [
    { kind: 'run', id: 'string', maxCallUsd: 0.01, capUsd: 0.5, paceMs: 0, order: 'interleave-lanes', wallet: { kind: 'none', note: 'test' } },
    { kind: 'run', id: 'scrapfly', maxCallUsd: 0.001, capUsd: 0.5, paceMs: 0, order: 'default-first', wallet: { kind: 'credits', unit: 'credits', start: 10, floor: 2, worstPerCall: { default: 1, tuned: 6 }, usdPerUnit: 0.00015 } },
  ], ...over,
});
const ok = (markdown: string, credits: number | null = null): ToolOutcome => ({ kind: 'ok', data: { track: 'scrape', markdown, finalUrl: null }, ms: 5, billing: { usd: (credits ?? 1) * 0.00015, basis: credits === null ? 'list-price' : 'reported', credits } });
const fake = (id: Adapter['id'], outcome: () => ToolOutcome, seen: string[]): Adapter => ({ id, displayName: id, cohort: 'scraping-infra', apiVersion: 'test', scrape: async ({ url }, ctx) => { seen.push(`${id}|${ctx.lane}|${url}`); return outcome(); } });

test('one provider call per task, provider and lane; raw and agent units share it', () => {
  const m = manifest([doc('d1'), api('a1')], ['string']);
  assert.equal(m.cohort.kind === 'expected' ? m.cohort.units.length : 0, 6);
  assert.deepEqual(callsFor(m, null).map(c => `${c.task.id}|${c.lane}`), ['d1|default', 'd1|tuned', 'a1|default', 'a1|tuned']);
  assert.deepEqual(callsFor(m, new Set(['api-fetch'])).map(c => c.task.id), ['a1', 'a1']);
});

test('wallet floor stops a worst-case tuned call while a default call still fits', () => {
  const p = config().providers[1];
  if (p?.kind !== 'run') throw new Error('fixture');
  const spent = spentSoFar([{ kind: 'settle', key: 't|scrapfly|default', attempt: 'a1', at: '2026-10-30T00:00:00.000Z', billedUsd: 0.0006, basis: 'reported', credits: 4, uncertain: false, walletUsed: 4, outcome: 'ok', ms: 1, requests: [] }]);
  assert.equal(guard({ provider: p, lane: 'default', spent, caps: config().capUsd }).kind, 'go');
  const tuned = guard({ provider: p, lane: 'tuned', spent, caps: config().capUsd });
  assert.equal(tuned.kind, 'stop');
  assert.match(tuned.kind === 'stop' ? tuned.reason : '', /wallet floor/);
});

test('an unsettled dispatch keeps its reservation and an uncertain bill counts its worst case', () => {
  const events: LedgerEvent[] = [{ kind: 'dispatch', key: 't|string|default', attempt: 'a1', at: '2026-10-30T00:00:00.000Z', reservedUsd: 0.01, reservedWallet: 0 }];
  assert.equal(spentSoFar(events).providerUsd.get('string'), 0.01);
  const w = { kind: 'credits' as const, unit: 'credits', start: 10, floor: 2, worstPerCall: { default: 1, tuned: 6 }, usdPerUnit: 0.00015 };
  assert.equal(walletUsed(w, ok('x', 3), false, 'tuned'), 3);
  assert.equal(walletUsed(w, ok('x', 3), true, 'tuned'), 6);
});

test('runWave resumes without a second call or duplicate row, and records floor skips in the ledger', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'v21-live-'));
  const paths = { publicDir: join(dir, 'pub'), privateDir: join(dir, 'priv') };
  const m = manifest([doc('d1'), doc('d2')], ['string', 'scrapfly']);
  const seen: string[] = [];
  const adapters = { string: fake('string', () => ok('# Hello\n\nhello'), seen), scrapfly: fake('scrapfly', () => ok('# Hello', 3), seen) };
  const first = await runWave({ config: config(), manifest: m, paths, kinds: null, adapters, stop: new AbortController().signal });
  // Scrapfly: two defaults (3 credits each) leave 4; a tuned worst case of 6 would cross the floor of 2.
  assert.deepEqual(first, { dispatched: 6, skipped: 2, resumed: 0, unresolved: 0 });
  assert.deepEqual(seen.filter(s => s.startsWith('scrapfly')).map(s => s.split('|')[1]), ['default', 'default']);
  const again = await runWave({ config: config(), manifest: m, paths, kinds: null, adapters, stop: new AbortController().signal });
  assert.equal(again.dispatched, 0);
  assert.equal(seen.length, 6);
  const rows = await readRows(rawRowsPath(paths));
  assert.equal(new Set(rows.map(r => `${r.taskId}|${r.provider}|${r.lane}`)).size, rows.length);
  const ledger = await readLedger(join(paths.publicDir, 'calls.jsonl'));
  assert.ok(ledger.filter(e => e.kind === 'skip').every(e => e.kind === 'skip' && /wallet floor/.test(e.reason)));
  assert.match(await readFile(rawRowsPath(paths), 'utf8'), /"evaluation":\{"kind":"raw"\}/);
});

test('captured requests drop secrets, and TTFB is measured only for a single scrape request', async () => {
  installCapture();
  process.env.WEB_BENCH_TEST_SECRET_KEY = 'sk-live-test-123456';
  const server = createServer((req, res) => { if (req.url?.startsWith('/scrape')) { res.writeHead(200, { 'x-billed-request-type': 'browser_standard' }); res.flushHeaders(); setTimeout(() => res.end('{"ok":1}'), 60); } else { req.resume(); res.writeHead(404).end(); } });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  try {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const { requests } = await capture(async () => { const body = await (await fetch(`http://127.0.0.1:${port}/scrape?key=sk-live-test-123456`, { method: 'POST', headers: { Authorization: 'Bearer sk-live-test-123456', 'X-Engine': 'browser' }, body: '{"token":"sk-live-test-123456"}' })).text(); assert.equal(body, '{"ok":1}'); });
    assert.equal(requests.length, 1);
    // Headers are flushed first; the body byte arrives about 60 ms later and is timed on its own.
    const [r] = requests;
    assert.ok(r && r.headersMs !== null && r.firstBodyByteMs !== null && r.firstBodyByteMs - r.headersMs >= 40);
    assert.doesNotMatch(JSON.stringify(requests), /sk-live-test/);
    assert.equal(requests[0]?.headers['x-engine'], 'browser');
    // Rewrite the host so the provider endpoint matcher applies.
    const asString = requests.map(r => ({ ...r, url: 'https://request.usestring.ai/v1/fetch' }));
    const t = telemetryOf('string', asString);
    assert.equal(t.firstByte.kind, 'measured');
    assert.deepEqual(t.executionPath, { kind: 'provider-reported', path: 'browser', field: 'x-billed-request-type: browser_standard' });
    assert.equal(telemetryOf('string', [...asString, ...asString]).firstByte.kind, 'unavailable');
  } finally { server.close(); delete process.env.WEB_BENCH_TEST_SECRET_KEY; }
});

test('freeze keys: first H1 drops permalink markers and decodes entities', () => {
  assert.equal(firstH1('<h1 id="x">Development - Contributing<a class="headerlink" href="#x">&para;</a></h1>'), 'Development - Contributing');
  assert.equal(firstH1('<h1>Getting Started <a href="#g">&#8203;</a></h1>'), 'Getting Started');
});

test('extraction replays the v2 first turn and requires exactly the task fields', () => {
  const t = doc('d1');
  const messages = extractionMessages(t, ok('# Hello'));
  assert.deepEqual(messages.map(m => m.role), ['system', 'user', 'assistant', 'tool']);
  assert.deepEqual(parseAnswer('{"heading":"Hello"}', t), { heading: 'Hello' });
  assert.throws(() => parseAnswer('{"heading":"Hello","extra":1}', t));
});

test('rendered-field: raw grades presence, agent grades only the extracted field', () => {
  const t: Extract<ExpansionTask, { kind: 'rendered-field' }> = { kind: 'rendered-field', id: 'r', site: 'x', url: 'https://x.test/r', instruction: 'i', live: { kind: 'fixture', path: 't' }, field: 'published', accept: ['May 25, 2023', '2023-05-25'],
    keySource: { url: 'https://x.test/api', checkedAt: '2026-10-30T00:00:00.000Z', value: '2023-05-25' }, initialHtml: { checkedAt: '2026-10-30T00:00:00.000Z', sha256: '0'.repeat(64), bytes: 1, scriptsChecked: 0, acceptedValuesAbsent: true }, browser: 'b' };
  assert.equal(verifyRenderedField(t, { evaluation: { kind: 'raw' }, answer: { kind: 'none' } }, 'Published: May 25, 2023').verdict, 'pass');
  assert.equal(verifyRenderedField(t, { evaluation: { kind: 'raw' }, answer: { kind: 'none' } }, 'Loading...').verdict, 'fail');
  assert.equal(verifyRenderedField(t, { evaluation: { kind: 'agent', model: 'm' }, answer: { kind: 'extracted', model: 'm', value: { published: '2023-05-25' } } }, 'nothing').verdict, 'pass');
  assert.equal(verifyRenderedField(t, { evaluation: { kind: 'agent', model: 'm' }, answer: { kind: 'extracted', model: 'm', value: { published: 'May 2023' } } }, 'May 25, 2023').verdict, 'fail');
});

test('Wilson interval brackets the observed rate and widens for small samples', () => {
  const [lo, hi] = wilson(7, 10);
  assert.ok(lo < 0.7 && hi > 0.7 && lo > 0.3 && hi < 0.95);
  assert.deepEqual(wilson(0, 0), [0, 1]);
  assert.equal(wilson(5, 5)[1], 1);
  assert.equal(wilson(0, 5)[0], 0);
});

test('report latency counts a call shared by raw and agent units once', async () => {
  const { buildReport, liveLookup } = await import('./verify.ts');
  const m = manifest([doc('d1')], ['string']);
  const base = { taskId: 'd1', provider: 'string', lane: 'default', startedAt: '2026-10-30T00:00:00.000Z', outcome: ok('# Hello'), telemetry: { firstByte: { kind: 'unavailable', reason: 't' }, executionPath: { kind: 'unknown' } } } as const;
  const rows = [
    { ...base, answer: { kind: 'none' }, evaluation: { kind: 'raw' } },
    { ...base, answer: { kind: 'extracted', model: ANSWER_MODEL, value: { heading: 'Hello' } }, evaluation: { kind: 'agent', model: ANSWER_MODEL } },
  ].map(r => outcomeRowSchema.parse(r));
  const one = manifestSchema.parse({ ...m, cohort: { kind: 'expected', units: m.cohort.kind === 'expected' ? m.cohort.units.filter(u => u.lane === 'default') : [] } });
  const report = await buildReport({ manifest: one, rows, live: liveLookup({ kind: 'disabled' }), liveMode: 'disabled', raw: { tasks: '', outcomes: '' }, cohortOverride: { kind: 'none' }, assumeEvaluation: { kind: 'none' }, env: {} });
  assert.equal(report.accounting.kind, 'valid');
  if (report.accounting.kind === 'valid') assert.deepEqual(report.accounting.latency.map(l => l.calls), [1]);
});

test('an unresolved provider attempt is never resent and keeps its reservation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'v21-live-'));
  const paths = { publicDir: join(dir, 'pub'), privateDir: join(dir, 'priv') };
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(paths.publicDir, { recursive: true });
  // A crash after dispatch: the open attempt, then a torn half line.
  await writeFile(join(paths.publicDir, 'calls.jsonl'), `${JSON.stringify({ kind: 'dispatch', key: 'd1|string|default', attempt: 'a-crashed', at: '2026-10-30T00:00:00.000Z', reservedUsd: 0.006, reservedWallet: 0 })}\n{"kind":"sett`);
  const seen: string[] = [];
  const m = manifest([doc('d1')], ['string']);
  const one = config({ providers: [{ kind: 'run', id: 'string', maxCallUsd: 0.006, capUsd: 0.5, paceMs: 0, order: 'interleave-lanes', wallet: { kind: 'none', note: 't' } }] });
  const stats = await runWave({ config: one, manifest: m, paths, kinds: null, adapters: { string: fake('string', () => ok('# Hello', null), seen) }, stop: new AbortController().signal });
  assert.deepEqual(stats, { dispatched: 1, skipped: 0, resumed: 0, unresolved: 1 });
  assert.deepEqual(seen, ['string|tuned|https://x.test/d1']);
  const spent = spentSoFar(await readLedger(join(paths.publicDir, 'calls.jsonl')));
  assert.ok(Math.abs((spent.providerUsd.get('string') ?? 0) - (0.006 + 0.00015)) < 1e-9);
  assert.deepEqual([...spent.unresolved], ['d1|string|default']);
});

async function mockModel(reply: () => string, ready: () => Promise<void> = () => new Promise((r) => setTimeout(r, 30))): Promise<{ url: string; hits: () => number; close: () => void }> {
  const { isModelRequest } = await import('../testing/model-route.ts');
  let hits = 0;
  const server = createServer((req, res) => {
    if (!isModelRequest(req, res)) return;
    hits++;
    req.resume();
    req.on('end', () => void ready().then(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply() } }], usage: { prompt_tokens: 1000, completion_tokens: 10 } })); }));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  return { url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`, hits: () => hits, close: () => server.close() };
}

test('concurrent extraction cannot overshoot the model cap, and each call is one recorded attempt', async () => {
  const { ModelClient } = await import('../model/index.ts');
  const dir = await mkdtemp(join(tmpdir(), 'v21-live-'));
  const paths = { publicDir: join(dir, 'pub'), privateDir: join(dir, 'priv') };
  const tasks = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].map(doc);
  const m = manifest(tasks, ['string']);
  const one = config({ providers: [{ kind: 'run', id: 'string', maxCallUsd: 0.001, capUsd: 0.5, paceMs: 0, order: 'interleave-lanes', wallet: { kind: 'none', note: 't' } }] });
  const wave = await runWave({ config: one, manifest: m, paths, kinds: null, adapters: { string: fake('string', () => ok('# Hello', null), []) }, stop: new AbortController().signal });
  // A settled call costs less than its estimate and frees room for another, so every reply waits until
  // the cap has refused all the other rows. Otherwise a fast call lets a fourth one through, within the cap.
  const refused = async () => {
    while ((await readLedger(join(paths.publicDir, 'calls.jsonl'))).filter(e => e.kind === 'skip').length < wave.dispatched - 3) await new Promise(r => setTimeout(r, 10));
  };
  const server = await mockModel(() => '{"heading":"Hello"}', refused);
  try {
    const client = new ModelClient({ baseUrl: server.url, token: 't', retries: 0 });
    const estimate = client.estimate({ messages: extractionMessages(tasks[0]!, ok('# Hello')), tools: [] });
    // Room for exactly three in-flight estimates on top of provider spend.
    const capped = { ...one, capUsd: { providers: 1, model: estimate * 3.5, total: 2 } };
    const stats = await runExtraction({ config: capped, manifest: m, paths, client, stop: new AbortController().signal, concurrency: 4 });
    const ledger = await readLedger(join(paths.publicDir, 'calls.jsonl'));
    const dispatches = ledger.filter(e => e.kind === 'model-dispatch').length;
    assert.equal(dispatches, 3);
    assert.equal(server.hits(), 3);
    assert.equal(stats.extracted, 3);
    assert.ok(spentSoFar(ledger).modelUsd <= capped.capUsd.model);
    assert.equal(spentSoFar(ledger).modelReservedUsd, 0);
  } finally { server.close(); }
});

test('H1 parsing decodes character references, so an entity permalink marker is still a permalink', async () => {
  const { firstMarkdownH1 } = await import('./markdown.ts');
  // Spider's stored forms for Typer and FastAPI (default lane, 2026-10-30).
  assert.equal(firstMarkdownH1('# Development - Contributing[&para;](#development-contributing)\n'), 'Development - Contributing');
  assert.equal(firstMarkdownH1('# First Steps[&para;](#first-steps)\n'), 'First Steps');
  assert.equal(firstMarkdownH1('# C&#35; &amp; .NET\n'), 'C# & .NET');
});

test("String's x-status-code is a provider-reported target status, kept out of the score", async () => {
  const { verifyApiFetch } = await import('./verify.ts');
  const req = { method: 'POST', url: 'https://request.usestring.ai/v1/fetch', headers: {}, body: null, status: 200, headersMs: 10, firstBodyByteMs: 12, responseHeaders: { 'x-status-code': '404' } };
  const t = telemetryOf('string', [req]);
  assert.deepEqual(t.sourceStatus, { kind: 'provider-reported', status: 404, field: 'x-status-code response header' });
  assert.equal(telemetryOf('firecrawl', [{ ...req, url: 'https://api.firecrawl.dev/v2/scrape' }]).sourceStatus?.kind, 'unavailable');
  const task = api('a1');
  if (task.kind !== 'api-fetch') throw new Error('fixture');
  const row = outcomeRowSchema.parse({ taskId: 'a1', provider: 'string', lane: 'default', startedAt: '2026-10-30T00:00:00.000Z', outcome: ok('{"a":1}'), telemetry: t, answer: { kind: 'none' }, evaluation: { kind: 'raw' } });
  const judged = verifyApiFetch(task, row, '{"a":1}');
  assert.equal(judged.verdict, 'pass');
  assert.deepEqual([judged.metrics.sourceStatus, judged.metrics.sourceStatusVerification], [404, 'provider-reported']);
  assert.ok(judged.checks.every(c => c.name !== 'status'));
});
