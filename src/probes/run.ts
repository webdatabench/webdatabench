// The runner: one call per page, in sequence, never retried. Each call appends one line to calls.jsonl with the
// response's hash and size. Response bodies go to results/raw-private, which git ignores.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { lookup } from 'node:dns/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { classify, redact, secret, transportCode } from '../adapters/http.ts';
import type { Check } from '../expansion/text.ts';
import { checkPage, revisionIn, WINDOW_MS, windowAt } from './check.ts';
import { freshnessPages, FRESHNESS_SPARE_WINDOWS, FRESHNESS_WINDOWS, pagesOf, type ProbeName, type ProbePage } from './pages.ts';
import type { PageAnswer, ProbeProvider } from './providers.ts';

export const CALL_TIMEOUT_MS = 60_000;
export const MAX_USD = 3;
const checkSchema = z.object({ name: z.string(), pass: z.boolean(), note: z.string() });
export const callSchema = z.object({
  id: z.string(), provider: z.string(), probe: z.enum(['speed', 'rendering', 'fidelity', 'freshness', 'extraction']), family: z.string(), url: z.string(),
  setting: z.enum(['provider-default', 'matrix']), window: z.number().int().nullable(), when: z.enum(['before', 'after']).nullable(),
  startedAt: z.iso.datetime(), ms: z.number(), firstByteMs: z.number().nullable(), serverDate: z.string().nullable(),
  httpStatus: z.number().int().nullable(), outcome: z.enum(['ok', 'error', 'not-on-account']), error: z.string().nullable(), errorMessage: z.string().nullable(),
  usd: z.number(), responseSha256: z.string().nullable(), responseBytes: z.number().int(), contentChars: z.number().int(),
  revision: z.number().int().nullable(), crossedBoundary: z.boolean(), checks: z.array(checkSchema), pass: z.boolean(),
});
export type CallRow = z.infer<typeof callSchema>;
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export interface RunContext { readonly provider: ProbeProvider; readonly campaign: string; readonly dir: string; readonly privateDir: string; readonly fetch?: Fetch; readonly now?: () => number; readonly wait?: (ms: number) => Promise<unknown>; readonly timeoutMs?: number }

export async function readCalls(dir: string): Promise<CallRow[]> {
  const path = join(dir, 'calls.jsonl');
  return existsSync(path) ? (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(l => callSchema.parse(JSON.parse(l))) : [];
}

export async function callPage(page: ProbePage, ctx: RunContext): Promise<{ row: CallRow; raw: string }> {
  const { provider } = ctx, now = ctx.now ?? Date.now;
  const setting = page.change?.setting ?? 'provider-default';
  const { path, body } = provider.request({ probe: page.probe, url: page.url, cache: setting, extraction: page.extraction });
  const key = secret(provider.key);
  const startedAtMs = now(), start = performance.now();
  let raw = '', httpStatus: number | null = null, serverDate: string | null = null, firstByteMs: number | null = null;
  let answer: PageAnswer | null = null, failure: { kind: string; message: string } | null = null, refused: string | null = null, ms: number;
  const signal = AbortSignal.timeout(ctx.timeoutMs ?? CALL_TIMEOUT_MS);
  try {
    const response = await (ctx.fetch ?? fetch)(provider.origin + path, {
      method: 'POST', redirect: 'error', signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body),
    });
    firstByteMs = performance.now() - start;
    httpStatus = response.status; serverDate = response.headers.get('date');
    raw = await response.text();
    ms = performance.now() - start;
    if (!response.ok) {
      refused = provider.notOnAccount(response.status, raw);
      const message = redact(raw).slice(0, 600);
      failure = { kind: classify(message, response.status), message };
    } else {
      try { answer = provider.read(JSON.parse(raw)); } catch (error) { failure = { kind: 'other', message: `Unreadable response: ${redact(error instanceof Error ? error.message : String(error)).slice(0, 300)}` }; }
      if (answer?.failure) failure = { kind: classify(answer.failure.message, answer.failure.status), message: redact(answer.failure.message).slice(0, 600) };
      else if (answer && page.probe !== 'extraction' && !answer.content.trim()) failure = { kind: 'empty', message: 'Provider returned blank content' };
    }
  } catch (error) {
    ms = performance.now() - start;
    failure = signal.aborted ? { kind: 'timeout', message: 'Deadline exceeded' } : { kind: 'network', message: `${redact(error instanceof Error ? error.message : String(error)).slice(0, 300)} ${transportCode(error) ?? ''}`.trim() };
  }
  const checks: Check[] = failure || !answer ? [] : checkPage(page, { content: answer.content, extracted: answer.extracted, startedAtMs });
  const row: CallRow = {
    id: page.id, provider: provider.id, probe: page.probe, family: page.family, url: page.url, setting, window: page.change?.window ?? null, when: page.change?.when ?? null,
    startedAt: new Date(startedAtMs).toISOString(), ms, firstByteMs, serverDate, httpStatus,
    outcome: refused ? 'not-on-account' : failure ? 'error' : 'ok', error: failure?.kind ?? null, errorMessage: refused ?? failure?.message ?? null,
    usd: answer?.usd ?? 0, responseSha256: raw ? createHash('sha256').update(raw).digest('hex') : null, responseBytes: Buffer.byteLength(raw), contentChars: answer?.content.length ?? 0,
    revision: page.probe === 'freshness' && answer ? revisionIn(answer.content) : null,
    crossedBoundary: page.probe === 'freshness' && windowAt(startedAtMs) !== windowAt(startedAtMs + ms),
    checks, pass: !failure && checks.length > 0 && checks.every(c => c.pass),
  };
  return { row, raw };
}

/** Sends a page once ever per results directory: the id is written down before the call leaves, so a crash cannot turn into a retry. */
async function once(page: ProbePage, ctx: RunContext): Promise<CallRow> {
  const sent = join(ctx.privateDir, 'dispatched.txt');
  await mkdir(ctx.privateDir, { recursive: true }); await mkdir(ctx.dir, { recursive: true });
  if (existsSync(sent) && (await readFile(sent, 'utf8')).split('\n').includes(page.id)) throw new Error(`${page.id} was already called in this run`);
  const spent = (await readCalls(ctx.dir)).reduce((sum, r) => sum + r.usd, 0);
  if (spent > MAX_USD) throw new Error(`stopped: $${spent.toFixed(4)} spent, over the $${MAX_USD} limit`);
  await appendFile(sent, `${page.id}\n`);
  const { row, raw } = await callPage(page, ctx);
  await appendFile(join(ctx.dir, 'calls.jsonl'), `${JSON.stringify(row)}\n`);
  await writeFile(join(ctx.privateDir, `${page.id}.json`), redact(raw), { mode: 0o600 });
  return row;
}

/** The earlier pair ends well before the change; the later pair starts ten seconds after it, which is more than the clocks can differ. */
export const BEFORE_MS = 150_000;
export const AFTER_MS = 10_000;
async function runFreshness(ctx: RunContext, report: (row: CallRow) => void): Promise<void> {
  const now = ctx.now ?? Date.now, wait = ctx.wait ?? delay;
  let kept = 0;
  for (let window = 1; kept < FRESHNESS_WINDOWS && window <= FRESHNESS_WINDOWS + FRESHNESS_SPARE_WINDOWS; window++) {
    const boundary = (windowAt(now() + BEFORE_MS) + 1) * WINDOW_MS;
    const pages = freshnessPages(window, ctx.campaign), rows: CallRow[] = [];
    for (const when of ['before', 'after'] as const) {
      await wait(Math.max(0, boundary + (when === 'before' ? -BEFORE_MS : AFTER_MS) - now()));
      for (const page of pages.filter(p => p.change?.when === when)) { const row = await once(page, ctx); rows.push(row); report(row); }
    }
    const inTime = rows.every(r => windowAt(Date.parse(r.startedAt)) === windowAt(boundary) - (r.when === 'before' ? 1 : 0) && !r.crossedBoundary);
    if (inTime) kept++;
  }
}

export async function runProbe(probe: ProbeName, ctx: RunContext, report: (row: CallRow) => void = () => {}): Promise<void> {
  if (probe === 'freshness') return runFreshness(ctx, report);
  for (const page of pagesOf(probe, ctx.campaign)) {
    const row = await once(page, ctx);
    report(row);
    if (row.outcome === 'not-on-account') return;
  }
}

/** Round trips from this client to the provider's API: the time to open a TCP connection, name lookup left out. */
export async function roundTrips(origin: string, samples = 10): Promise<number[]> {
  const { address } = await lookup(new URL(origin).hostname);
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    await new Promise<void>((resolve, reject) => { const socket = connect({ host: address, port: 443, timeout: 5000 }, () => { times.push(performance.now() - start); socket.destroy(); resolve(); }); socket.on('error', reject); socket.on('timeout', () => { socket.destroy(); reject(new Error('connect timeout')); }); });
  }
  return times;
}
