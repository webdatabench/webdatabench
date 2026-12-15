// SCB-16 live campaign driver: one guarded provider scrape per (task, provider, lane), stored privately,
// then one Haiku extraction per agent unit on the stored body, then the existing expansion report.
// Kept apart from the v2 runner and its results; nothing here reads or writes frozen v2 files.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeHTML } from 'entities';
import { z } from 'zod';
import type { Adapter, ProviderId, ToolOutcome } from '../core/types.ts';
import { billingUncertain, redact } from '../adapters/http.ts';
import { acquireLock } from '../run/storage.ts';
import { SYSTEM_PROMPT, truncateOutput } from '../agent/index.ts';
import { neutralTool } from '../agent/tools.ts';
import { ANSWER_MODEL, ModelClient, type Message } from '../model/index.ts';
import { fetchLive } from './drift.ts';
import { checkJson, bodyIntegrity } from './json.ts';
import { liveApi, liveDocs, liveDrift, liveHardened, liveRendered, type RenderedCandidate } from './live-tasks.ts';
import { manifestSchema, outcomeRowSchema, unitKey, type ExpansionKind, type ExpansionTask, type Manifest, type OutcomeRow, type Telemetry, type Unit } from './schema.ts';

export const sha256 = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');
const AGENT_KINDS: ReadonlySet<ExpansionKind> = new Set(['markdown-structure', 'drift', 'rendered-field']);
export const hasAgentUnit = (kind: ExpansionKind): boolean => AGENT_KINDS.has(kind);

// ---------- Freeze ----------

const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36';
type Get = (url: string, headers?: Record<string, string>) => Promise<{ readonly status: number; readonly url: string; readonly text: string }>;
export const directGet: Get = async (url, headers = {}) => {
  const response = await fetch(url, { headers: { 'User-Agent': BROWSER_UA, ...headers }, signal: AbortSignal.timeout(30_000) });
  return { status: response.status, url: response.url, text: await response.text() };
};
const htmlText = (s: string) => decodeHTML(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
/** First <h1> text with the permalink marker (¶, #, zero-width anchors) removed. */
export function firstH1(html: string): string | null {
  const m = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  return m?.[1] === undefined ? null : htmlText(m[1]).replace(/[​‌‍﻿]/g, '').replace(/\s*[¶#]\s*$/, '').trim() || null;
}
export const documentTitle = (html: string): string | null => { const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html); return m?.[1] === undefined ? null : htmlText(m[1]) || null; };
const at = (value: unknown, path: readonly (string | number)[]): unknown => path.reduce<unknown>((v, k) => (typeof v === 'object' && v !== null ? Object.getOwnPropertyDescriptor(v, k)?.value : undefined), value);
const sameOriginScripts = (html: string, base: string): string[] =>
  [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].flatMap(m => { try { const u = new URL(m[1] ?? '', base); return u.origin === new URL(base).origin ? [u.href] : []; } catch { return []; } });

export interface FreezeLog { readonly at: string; readonly taskId: string; readonly note: string }
async function freezeRendered(c: RenderedCandidate, get: Get, log: FreezeLog[]): Promise<ExpansionTask> {
  const now = new Date().toISOString();
  const page = await get(c.url, { Accept: 'text/html' });
  if (page.status !== 200) throw new Error(`${c.id}: initial HTML status ${page.status}`);
  const scripts = sameOriginScripts(page.text, page.url);
  const bodies = [page.text, ...(await Promise.all(scripts.map(async s => (await get(s)).text)))];
  for (const a of c.accept) if (bodies.some(b => b.includes(a))) throw new Error(`${c.id}: "${a}" is already in the initial HTML or a same-origin script`);
  const api = await get(c.api.url, { Accept: 'application/json', 'User-Agent': 'webdatabench SCB-16 freeze (github.com/webdatabench/webdatabench)' });
  const raw = at(JSON.parse(api.text), c.api.path);
  const value = c.api.transform === 'date' && typeof raw === 'string' ? raw.slice(0, 10) : raw;
  if (typeof value !== 'string' || !c.accept.includes(value)) throw new Error(`${c.id}: API value ${JSON.stringify(value)} is not an accepted spelling`);
  log.push({ at: now, taskId: c.id, note: `initial HTML ${page.text.length} bytes + ${scripts.length} same-origin scripts lack ${JSON.stringify(c.accept)}; API ${c.api.url} gives ${value}` });
  return { kind: 'rendered-field', id: c.id, site: c.site, url: c.url, field: c.field, accept: [...c.accept],
    instruction: `Read the page at ${c.url}. Return JSON with string field "${c.field}": ${c.fieldDescription}. Use null when it is not on the page.`,
    live: { kind: 'verified', checkedAt: now, via: `${c.browser}; key from ${c.api.url}` },
    keySource: { url: c.api.url, checkedAt: now, value },
    initialHtml: { checkedAt: now, sha256: sha256(page.text), bytes: page.text.length, scriptsChecked: scripts.length, acceptedValuesAbsent: true },
    browser: c.browser };
}

/** Builds the campaign manifest from live sources. Refuses when any key or precondition does not hold today. */
/** Units left out of the cohort before any call, with the reason; they are reported as not run, never as failures. */
export interface DeclaredNotRun { readonly provider: ProviderId; readonly lane: 'default' | 'tuned'; readonly taskIds: readonly string[]; readonly reason: string }
export type Exclusion = (task: ExpansionTask, provider: ProviderId, lane: 'default' | 'tuned') => string | null;
export async function freezeManifest(args: { readonly providers: readonly ProviderId[]; readonly lanes: readonly ('default' | 'tuned')[]; readonly exclude?: Exclusion; readonly get?: Get }): Promise<{ manifest: Manifest; log: FreezeLog[]; declaredNotRun: DeclaredNotRun[] }> {
  const get = args.get ?? directGet;
  const log: FreezeLog[] = [];
  const now = () => new Date().toISOString();
  const tasks: ExpansionTask[] = [...liveHardened];
  for (const c of liveRendered) tasks.push(await freezeRendered(c, get, log));
  for (const t of liveApi) {
    const r = await get(t.url, { Accept: 'application/json', 'User-Agent': 'webdatabench SCB-16 freeze (github.com/webdatabench/webdatabench)' });
    const integrity = bodyIntegrity(r.text);
    if (r.status !== t.expectStatus || integrity.kind !== 'json') throw new Error(`${t.id}: direct GET ${r.status}, ${integrity.kind}`);
    const failed = t.assertions.map(a => checkJson(a, integrity.value)).filter(c => !c.pass);
    if (failed.length) throw new Error(`${t.id}: assertions fail on the live body: ${failed.map(f => f.name).join(', ')}`);
    tasks.push({ ...t, live: { kind: 'verified', checkedAt: now(), via: `direct GET from ms-a2: ${r.status}, ${r.text.length} bytes, sha256 ${sha256(r.text)}` } });
    log.push({ at: now(), taskId: t.id, note: `status ${r.status}, assertions hold` });
  }
  for (const d of liveDocs) {
    const r = await get(d.url, { Accept: 'text/html' });
    const h1 = firstH1(r.text), title = documentTitle(r.text);
    if (r.status !== 200 || !h1 || !title || h1 === title) throw new Error(`${d.id}: status ${r.status}, h1 ${JSON.stringify(h1)}, title ${JSON.stringify(title)}`);
    tasks.push({ kind: 'markdown-structure', id: d.id, site: d.site, url: d.url, expectedH1: h1, documentTitle: title,
      instruction: `Read the documentation at ${d.url}. Return JSON with string field "heading", the first level-one heading on that page. Omit the heading's permalink marker.`,
      live: { kind: 'verified', checkedAt: now(), via: `direct GET from ms-a2; first <h1> and <title> of ${r.text.length} bytes, sha256 ${sha256(r.text)}` }, signals: [...d.signals], evidence: d.evidence });
    log.push({ at: now(), taskId: d.id, note: `h1 ${JSON.stringify(h1)} title ${JSON.stringify(title)}` });
  }
  for (const d of liveDrift) {
    const v = await fetchLive(d.registry);
    if (v.kind !== 'ok') throw new Error(`${d.id}: registry ${v.url} unavailable: ${v.reason}`);
    tasks.push({ kind: 'drift', id: d.id, site: d.site, url: d.url, registry: d.registry, instruction: d.instruction,
      live: { kind: 'verified', checkedAt: v.checkedAt, via: `${v.url} at freeze` }, frozen: { version: v.version, frozenAt: v.checkedAt, taskRef: d.id }, evidence: null });
    log.push({ at: now(), taskId: d.id, note: `registry ${v.url} = ${v.version}` });
  }
  const declared = new Map<string, { provider: ProviderId; lane: 'default' | 'tuned'; reason: string; taskIds: string[] }>();
  const units: Unit[] = tasks.flatMap(t => args.providers.flatMap(provider => args.lanes.flatMap(lane => {
    const reason = args.exclude?.(t, provider, lane) ?? null;
    if (reason !== null) {
      const k = JSON.stringify([provider, lane, reason]);
      const entry = declared.get(k) ?? { provider, lane, reason, taskIds: [] };
      entry.taskIds.push(t.id);
      declared.set(k, entry);
      return [];
    }
    return [
      { taskId: t.id, provider, lane, evaluation: { kind: 'raw' as const } },
      ...(hasAgentUnit(t.kind) ? [{ taskId: t.id, provider, lane, evaluation: { kind: 'agent' as const, model: ANSWER_MODEL } }] : []),
    ];
  })));
  return { manifest: manifestSchema.parse({ formatVersion: 1, version: 'v2.1', tasks, cohort: { kind: 'expected', units } }), log, declaredNotRun: [...declared.values()] };
}

// ---------- Campaign config ----------

const runProvider = z.enum(['contextdev', 'firecrawl', 'tinyfish', 'spider', 'linkup', 'scrapfly', 'browserbase', 'jina', 'string', 'you']);
/** What a provider's floor is counted in, and how one call's consumption is read from its billing. */
const walletSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('credits'), unit: z.string().min(1), start: z.number().nonnegative(), floor: z.number().nonnegative(), worstPerCall: z.object({ default: z.number().positive(), tuned: z.number().positive() }), usdPerUnit: z.number().positive() }),
  z.object({ kind: z.literal('requests'), start: z.number().int().nonnegative(), floor: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('none'), note: z.string().min(1) }),
]);
export type Wallet = z.infer<typeof walletSchema>;
export const liveConfigSchema = z.object({
  campaignId: z.string().regex(/^v21-(?:live|pilot)-\d{8}$/),
  manifestSha256: z.string().regex(/^[0-9a-f]{64}$/),
  model: z.literal(ANSWER_MODEL),
  timeoutMs: z.number().int().positive(),
  maxConcurrentProviders: z.number().int().min(1).max(4),
  capUsd: z.object({ providers: z.number().positive(), model: z.number().positive(), total: z.number().positive() }),
  env: z.object({ WEB_BENCH_JINA_TOKEN_BUDGET: z.string().regex(/^\d+$/) }),
  declaredNotRun: z.array(z.object({ provider: runProvider, lane: z.enum(['default', 'tuned']), taskIds: z.array(z.string().min(1)).min(1), reason: z.string().min(1) })),
  providers: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('run'), id: runProvider, maxCallUsd: z.number().positive(), capUsd: z.number().positive(), paceMs: z.number().int().nonnegative(), order: z.enum(['interleave-lanes', 'default-first']), wallet: walletSchema }),
    z.object({ kind: z.literal('not-run'), id: runProvider, reason: z.string().min(1) }),
  ])),
});
export type LiveConfig = z.infer<typeof liveConfigSchema>;
type RunProvider = Extract<LiveConfig['providers'][number], { kind: 'run' }>;

// ---------- Ledger ----------

export const callKey = (c: { readonly taskId: string; readonly provider: string; readonly lane: string }): string => `${c.taskId}|${c.provider}|${c.lane}`;
const requestLogSchema = z.object({ method: z.string(), url: z.string(), headers: z.record(z.string(), z.string()), body: z.string().nullable(), status: z.number().nullable(), headersMs: z.number().nullable(), firstBodyByteMs: z.number().nullable(), responseHeaders: z.record(z.string(), z.string()) });
export type RequestLog = z.infer<typeof requestLogSchema>;
/**
 * Every physical attempt has its own id. A provider attempt is `dispatch` then `settle`; a model attempt is
 * `model-dispatch` then `model`. An attempt with no closing event is unresolved: its reservation stays charged
 * and its unit is never retried automatically, because the provider may have done (and billed) the work.
 */
export const ledgerEventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dispatch'), key: z.string(), attempt: z.string(), at: z.iso.datetime(), reservedUsd: z.number(), reservedWallet: z.number() }),
  z.object({ kind: z.literal('settle'), key: z.string(), attempt: z.string(), at: z.iso.datetime(), billedUsd: z.number(), basis: z.string(), credits: z.number().nullable(), uncertain: z.boolean(), walletUsed: z.number(), outcome: z.string(), ms: z.number(), requests: z.array(requestLogSchema) }),
  z.object({ kind: z.literal('skip'), key: z.string(), at: z.iso.datetime(), reason: z.string() }),
  z.object({ kind: z.literal('model-dispatch'), key: z.string(), attempt: z.string(), at: z.iso.datetime(), reservedUsd: z.number() }),
  /** `evidenceSha256` hashes the exact tool message the model saw; `truncated` says the 12,000-byte evidence cap cut it. A failed attempt keeps its reservation as its cost. */
  z.object({ kind: z.literal('model'), key: z.string(), attempt: z.string(), at: z.iso.datetime(), estimatedUsd: z.number(), usd: z.number(), inputTokens: z.number(), outputTokens: z.number(), ms: z.number(), outcome: z.string(), truncated: z.boolean(), evidenceSha256: z.string() }),
]);
export type LedgerEvent = z.infer<typeof ledgerEventSchema>;
const lines = async (path: string): Promise<string[]> => { try { const t = await readFile(path, 'utf8'); return t.slice(0, t.lastIndexOf('\n') + 1).split('\n').filter(Boolean); } catch (e) { if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return []; throw e; } };
export const readLedger = async (path: string): Promise<LedgerEvent[]> => (await lines(path)).map(l => ledgerEventSchema.parse(JSON.parse(l)));
export const readRows = async (path: string): Promise<OutcomeRow[]> => (await lines(path)).map(l => outcomeRowSchema.parse(JSON.parse(l)));
/** Drops a torn last line left by a crash, so the next append starts on a fresh line. Run under the campaign lock. */
export async function repairTail(path: string): Promise<boolean> {
  let text: string;
  try { text = await readFile(path, 'utf8'); } catch (e) { if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return false; throw e; }
  if (text === '' || text.endsWith('\n')) return false;
  await writeFile(path, text.slice(0, text.lastIndexOf('\n') + 1), { mode: 0o600 });
  return true;
}

export interface Spent {
  /** Settled provider bills plus reservations of unresolved provider attempts, per provider: what the guards charge. */
  readonly providerUsd: Map<string, number>;
  readonly wallet: Map<string, number>;
  /** Settled model spend; failed attempts count at their reservation. */
  readonly modelUsd: number;
  readonly modelReservedUsd: number;
  readonly providerReservedUsd: number;
  /** Units whose provider or model attempt never closed. */
  readonly unresolved: Set<string>;
}
export function spentSoFar(events: readonly LedgerEvent[]): Spent {
  const providerUsd = new Map<string, number>(), wallet = new Map<string, number>();
  const open = new Map<string, Extract<LedgerEvent, { kind: 'dispatch' }>>(), openModel = new Map<string, Extract<LedgerEvent, { kind: 'model-dispatch' }>>();
  let modelUsd = 0;
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  for (const e of events) {
    switch (e.kind) {
      case 'dispatch': open.set(e.attempt, e); break;
      case 'settle': { open.delete(e.attempt); const provider = e.key.split('|')[1] ?? ''; add(providerUsd, provider, e.billedUsd); add(wallet, provider, e.walletUsed); break; }
      case 'skip': break;
      case 'model-dispatch': openModel.set(e.attempt, e); break;
      // A failed attempt's bill is unknown, so its reservation stands; a parsed or unparseable reply has a known bill.
      case 'model': openModel.delete(e.attempt); modelUsd += e.outcome.startsWith('error') ? Math.max(e.usd, e.estimatedUsd) : e.usd; break;
      default: { const exhaustive: never = e; return exhaustive; }
    }
  }
  let providerReservedUsd = 0;
  for (const d of open.values()) { const provider = d.key.split('|')[1] ?? ''; add(providerUsd, provider, d.reservedUsd); add(wallet, provider, d.reservedWallet); providerReservedUsd += d.reservedUsd; }
  const modelReservedUsd = [...openModel.values()].reduce((a, d) => a + d.reservedUsd, 0);
  return { providerUsd, wallet, modelUsd, modelReservedUsd, providerReservedUsd, unresolved: new Set([...open.values(), ...openModel.values()].map(d => d.key)) };
}

export const worstWallet = (w: Wallet, lane: 'default' | 'tuned'): number => (w.kind === 'credits' ? w.worstPerCall[lane] : w.kind === 'requests' ? 1 : 0);
export function walletUsed(w: Wallet, outcome: ToolOutcome, uncertain: boolean, lane: 'default' | 'tuned'): number {
  switch (w.kind) {
    case 'credits': {
      const used = outcome.billing.basis === 'reported' ? (outcome.billing.credits ?? outcome.billing.usd / w.usdPerUnit) : outcome.billing.usd / w.usdPerUnit;
      return uncertain ? Math.max(used, w.worstPerCall[lane]) : used;
    }
    case 'requests': return 1;
    case 'none': return 0;
    default: { const exhaustive: never = w; return exhaustive; }
  }
}

/** The dispatch decision, pure: every cap and floor must still hold after reserving the next call's worst case. */
export function guard(args: { readonly provider: RunProvider; readonly lane: 'default' | 'tuned'; readonly spent: Spent; readonly caps: LiveConfig['capUsd'] }): { readonly kind: 'go'; readonly reservedWallet: number } | { readonly kind: 'stop'; readonly reason: string } {
  const p = args.provider;
  const usd = args.spent.providerUsd.get(p.id) ?? 0;
  const allProviders = [...args.spent.providerUsd.values()].reduce((a, b) => a + b, 0);
  if (usd + p.maxCallUsd > p.capUsd + 1e-9) return { kind: 'stop', reason: `provider cap: $${usd.toFixed(4)} spent + $${p.maxCallUsd} reserve > $${p.capUsd}` };
  if (allProviders + p.maxCallUsd > args.caps.providers + 1e-9) return { kind: 'stop', reason: 'campaign provider cap' };
  if (allProviders + args.spent.modelUsd + args.spent.modelReservedUsd + p.maxCallUsd > args.caps.total + 1e-9) return { kind: 'stop', reason: 'campaign total cap' };
  const worst = worstWallet(p.wallet, args.lane);
  if (p.wallet.kind !== 'none') {
    const left = p.wallet.start - (args.spent.wallet.get(p.id) ?? 0) - worst;
    if (left < p.wallet.floor - 1e-9) return { kind: 'stop', reason: `wallet floor: ${left.toFixed(2)} ${p.wallet.kind === 'credits' ? p.wallet.unit : 'requests'} would remain after a worst-case call, floor ${p.wallet.floor}` };
  }
  return { kind: 'go', reservedWallet: worst };
}

// ---------- Request capture ----------

const scope = new AsyncLocalStorage<RequestLog[]>();
const SECRET_HEADERS = /^(?:authorization|x-api-key|x-bb-api-key|cookie)$/i;
const KEEP_RESPONSE = ['x-billed-request-type', 'x-final-url', 'x-status-code', 'x-credits-used', 'x-scrapfly-api-cost', 'x-usage-tokens', 'content-type'];
let installed = false;
/** Wraps fetch once. Inside `capture`, every request is logged with secrets removed; outside it fetch is unchanged. */
export function installCapture(): void {
  if (installed) return;
  installed = true;
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const log = scope.getStore();
    if (!log) return real(input, init);
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    for (const name of [...url.searchParams.keys()]) if (/^(?:key|api_key|token)$/i.test(name)) url.searchParams.set(name, '[REDACTED]');
    const headers = Object.fromEntries([...new Headers(init?.headers).entries()].filter(([k]) => !SECRET_HEADERS.test(k)).map(([k, v]) => [k, redact(v)]));
    const entry: RequestLog = { method: init?.method ?? 'GET', url: redact(url.href), headers, body: typeof init?.body === 'string' ? redact(init.body) : null, status: null, headersMs: null, firstBodyByteMs: null, responseHeaders: {} };
    log.push(entry);
    const start = performance.now();
    const response = await real(input, init);
    entry.status = response.status;
    entry.headersMs = performance.now() - start;
    for (const name of KEEP_RESPONSE) { const v = response.headers.get(name); if (v !== null) entry.responseHeaders[name] = v; }
    if (!response.body) return response;
    // Pass the body through unchanged while timing its first non-empty chunk; headers can arrive long before it.
    const reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) { controller.close(); return; }
        if (value.byteLength && entry.firstBodyByteMs === null) entry.firstBodyByteMs = performance.now() - start;
        controller.enqueue(value);
      },
      cancel: reason => reader.cancel(reason),
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}
export async function capture<T>(work: () => Promise<T>): Promise<{ readonly value: T; readonly requests: RequestLog[] }> {
  const requests: RequestLog[] = [];
  const value = await scope.run(requests, work);
  return { value, requests };
}

/** The provider endpoint that serves a scrape; first body byte is reported only when exactly one such request answered. */
const SCRAPE_ENDPOINT: Readonly<Record<z.infer<typeof runProvider>, (u: URL) => boolean>> = {
  string: u => u.host === 'request.usestring.ai' && u.pathname === '/v1/fetch',
  firecrawl: u => u.host === 'api.firecrawl.dev' && u.pathname === '/v2/scrape',
  contextdev: u => u.host === 'api.context.dev' && u.pathname.endsWith('/scrape'),
  tinyfish: u => u.host === 'api.fetch.tinyfish.ai',
  spider: u => u.host === 'api.spider.cloud' && u.pathname === '/scrape',
  linkup: u => u.host === 'api.linkup.so' && u.pathname === '/v1/fetch',
  scrapfly: u => u.host === 'api.scrapfly.io' && u.pathname === '/scrape',
  browserbase: u => u.host === 'api.browserbase.com' && u.pathname === '/v1/fetch',
  jina: u => u.host === 'r.jina.ai',
  you: () => false,
};
export function telemetryOf(provider: z.infer<typeof runProvider>, requests: readonly RequestLog[]): Telemetry {
  const scrapes = requests.filter(r => SCRAPE_ENDPOINT[provider](new URL(r.url)));
  const only = scrapes.length === 1 ? scrapes[0] : undefined;
  const firstByte: Telemetry['firstByte'] = only?.firstBodyByteMs != null
    ? { kind: 'measured', ms: only.firstBodyByteMs, event: 'first-byte' }
    : { kind: 'unavailable', reason: scrapes.length === 0 ? 'no provider scrape response received' : scrapes.length > 1 ? `${scrapes.length} scrape requests; time to first byte is ambiguous` : 'no response body byte was read' };
  const billed = only?.responseHeaders['x-billed-request-type'];
  const executionPath: Telemetry['executionPath'] = provider === 'string' && billed
    ? { kind: 'provider-reported', path: billed.startsWith('browser') ? 'browser' : 'http', field: `x-billed-request-type: ${billed}` }
    : { kind: 'unknown' };
  // String returns the target's status in x-status-code (its adapter reads it the same way); no other API here exposes it.
  const reported = Number(only?.responseHeaders['x-status-code']);
  const sourceStatus: Telemetry['sourceStatus'] = provider === 'string' && Number.isInteger(reported) && reported >= 100 && reported <= 599
    ? { kind: 'provider-reported', status: reported, field: 'x-status-code response header' }
    : { kind: 'unavailable', reason: 'this API does not report the target page status' };
  return { firstByte, executionPath, sourceStatus, bodyOrigin: { kind: 'unknown' } };
}

/** Telemetry re-derived from a settled call's recorded requests; the same function the dispatch used, so reports pick up later fixes to it. */
export const withLedgerTelemetry = (row: OutcomeRow, requests: readonly RequestLog[]): OutcomeRow => ({ ...row, telemetry: telemetryOf(runProvider.parse(row.provider), requests) });

// ---------- Paths ----------

export interface CampaignPaths { readonly publicDir: string; readonly privateDir: string }
export const pathsFor = (campaignId: string, root = 'results'): CampaignPaths => ({ publicDir: join(root, campaignId), privateDir: join(root, 'raw-private', campaignId) });
const ledgerPath = (p: CampaignPaths) => join(p.publicDir, 'calls.jsonl');
export const rawRowsPath = (p: CampaignPaths) => join(p.privateDir, 'raw-rows.jsonl');
export const agentRowsPath = (p: CampaignPaths) => join(p.privateDir, 'agent-rows.jsonl');
const append = (path: string, value: unknown) => appendFile(path, `${JSON.stringify(value)}\n`, { mode: 0o600 });

/** One campaign process at a time: the ledger's check-then-append is serialized only within a process. */
export async function withCampaignLock<T>(paths: CampaignPaths, work: () => Promise<T>): Promise<T> {
  await mkdir(paths.publicDir, { recursive: true });
  const path = join(paths.publicDir, '.live.lock');
  const lock = await acquireLock(path);
  try { return await work(); } finally { await lock.close(); await unlink(path); }
}

// ---------- Dispatch ----------

export interface CallPlan { readonly task: ExpansionTask; readonly provider: z.infer<typeof runProvider>; readonly lane: 'default' | 'tuned' }
/** Provider calls the cohort needs: one per (task, provider, lane), raw and agent units share it. */
export function callsFor(manifest: Manifest, kinds: ReadonlySet<ExpansionKind> | null): CallPlan[] {
  if (manifest.cohort.kind !== 'expected') throw new Error('live campaign needs an expected cohort');
  const tasks = new Map(manifest.tasks.map(t => [t.id, t]));
  const seen = new Set<string>();
  return manifest.cohort.units.flatMap(u => {
    const task = tasks.get(u.taskId);
    const provider = runProvider.parse(u.provider);
    const key = callKey(u);
    if (!task || seen.has(key) || (kinds && !kinds.has(task.kind))) return [];
    seen.add(key);
    return [{ task, provider, lane: u.lane }];
  });
}
function ordered(calls: readonly CallPlan[], order: RunProvider['order']): CallPlan[] {
  if (order === 'interleave-lanes') return [...calls];
  return [...calls.filter(c => c.lane === 'default'), ...calls.filter(c => c.lane === 'tuned')];
}

export async function runWave(args: {
  readonly config: LiveConfig; readonly manifest: Manifest; readonly paths: CampaignPaths; readonly kinds: ReadonlySet<ExpansionKind> | null;
  readonly adapters: Readonly<Record<string, Adapter>>; readonly stop: AbortSignal; readonly report?: (line: object) => void;
}): Promise<{ readonly dispatched: number; readonly skipped: number; readonly resumed: number; readonly unresolved: number }> {
  await mkdir(args.paths.publicDir, { recursive: true });
  await mkdir(args.paths.privateDir, { recursive: true, mode: 0o700 });
  installCapture();
  for (const path of [ledgerPath(args.paths), rawRowsPath(args.paths)]) if (await repairTail(path)) args.report?.({ repairedTornTail: path });
  const done = new Set((await readRows(rawRowsPath(args.paths))).map(callKey));
  const unresolved = spentSoFar(await readLedger(ledgerPath(args.paths))).unresolved;
  const all = callsFor(args.manifest, args.kinds);
  const keyOf = (c: CallPlan) => callKey({ taskId: c.task.id, provider: c.provider, lane: c.lane });
  const stats = { dispatched: 0, skipped: 0, resumed: all.filter(c => done.has(keyOf(c))).length, unresolved: all.filter(c => !done.has(keyOf(c)) && unresolved.has(keyOf(c))).length };
  // One serialized writer: ledger reads and appends never interleave across providers.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = chain.then(work); chain = next.catch(() => undefined); return next; };
  const runOne = async (p: RunProvider) => {
    const scrape = args.adapters[p.id]?.scrape;
    if (!scrape) throw new Error(`${p.id} has no scrape adapter`);
    let last = 0;
    for (const c of ordered(all.filter(x => x.provider === p.id), p.order)) {
      const key = callKey({ taskId: c.task.id, provider: c.provider, lane: c.lane });
      // A dispatched attempt with no outcome may have been served and billed; it is reported, never resent.
      if (done.has(key) || args.stop.aborted) continue;
      if (unresolved.has(key)) { args.report?.({ key, unresolved: 'dispatched earlier with no recorded outcome; not resent' }); continue; }
      const attempt = randomUUID();
      const decision = await serial(async () => {
        const d = guard({ provider: p, lane: c.lane, spent: spentSoFar(await readLedger(ledgerPath(args.paths))), caps: args.config.capUsd });
        if (d.kind === 'stop') await append(ledgerPath(args.paths), { kind: 'skip', key, at: new Date().toISOString(), reason: d.reason } satisfies LedgerEvent);
        else await append(ledgerPath(args.paths), { kind: 'dispatch', key, attempt, at: new Date().toISOString(), reservedUsd: p.maxCallUsd, reservedWallet: d.reservedWallet } satisfies LedgerEvent);
        return d;
      });
      if (decision.kind === 'stop') { stats.skipped++; args.report?.({ key, skipped: decision.reason }); continue; }
      const wait = last + p.paceMs - Date.now();
      if (wait > 0) await delay(wait);
      last = Date.now();
      const startedAt = new Date().toISOString();
      const { value: outcome, requests } = await capture(() => scrape({ url: c.task.url }, { lane: c.lane, timeoutMs: args.config.timeoutMs, signal: args.stop }));
      // Unknown cost (a timeout, or a bill the adapter never read) keeps the full reservation, as the v2 runner does.
      const uncertain = billingUncertain(outcome.billing) || (outcome.kind === 'error' && outcome.error === 'timeout');
      const billedUsd = uncertain ? Math.max(outcome.billing.usd, p.maxCallUsd) : outcome.billing.usd;
      const row: OutcomeRow = outcomeRowSchema.parse({ taskId: c.task.id, provider: c.provider, lane: c.lane, startedAt, outcome, telemetry: telemetryOf(c.provider, requests), answer: { kind: 'none' }, evaluation: { kind: 'raw' } });
      await serial(async () => {
        await append(rawRowsPath(args.paths), row);
        await append(ledgerPath(args.paths), { kind: 'settle', key, attempt, at: new Date().toISOString(), billedUsd, basis: outcome.billing.basis, credits: outcome.billing.credits, uncertain, walletUsed: walletUsed(p.wallet, outcome, uncertain, c.lane), outcome: outcome.kind === 'ok' ? 'ok' : `error:${outcome.error}`, ms: outcome.ms, requests } satisfies LedgerEvent);
      });
      done.add(key);
      stats.dispatched++;
      args.report?.({ key, outcome: outcome.kind === 'ok' ? `ok ${outcome.data.track === 'scrape' ? outcome.data.markdown.length : 0} chars` : `${outcome.error}: ${outcome.message.slice(0, 120)}`, ms: Math.round(outcome.ms), usd: billedUsd });
    }
  };
  const run = args.config.providers.filter((p): p is RunProvider => p.kind === 'run');
  const queue = [...run];
  await Promise.all(Array.from({ length: Math.min(args.config.maxConcurrentProviders, queue.length) }, async () => { for (let p = queue.shift(); p; p = queue.shift()) await runOne(p); }));
  await chain;
  return stats;
}

// ---------- Extraction ----------

const fieldsOf = (task: ExpansionTask): { name: string; type: string }[] => {
  switch (task.kind) {
    case 'markdown-structure': return [{ name: 'heading', type: 'text' }];
    case 'drift': return [{ name: 'version', type: 'version' }];
    case 'rendered-field': return [{ name: task.field, type: 'text' }];
    default: throw new Error(`${task.kind} has no agent unit`);
  }
};
/** The v2 agent's first turn, replayed on the stored response: same system prompt, input shape, neutral tool and 12,000-byte evidence cap, answer forced. */
export function extractionMessages(task: ExpansionTask, outcome: ToolOutcome): Message[] {
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify({ instruction: task.instruction, input: { track: 'scrape', url: task.url }, fields: fieldsOf(task), maxToolCalls: 1 }) },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_scrape_1', type: 'function', function: { name: 'scrape', arguments: JSON.stringify({ url: task.url }) } }] },
    { role: 'tool', tool_call_id: 'call_scrape_1', content: truncateOutput(outcome).text },
  ];
}
export function parseAnswer(content: string, task: ExpansionTask): unknown {
  const parsed: unknown = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  const record = z.record(z.string(), z.unknown()).parse(parsed);
  const names = fieldsOf(task).map(f => f.name);
  if (Object.keys(record).length !== names.length || !names.every(n => n in record)) throw new Error('incorrect answer fields');
  return record;
}

export async function runExtraction(args: { readonly config: LiveConfig; readonly manifest: Manifest; readonly paths: CampaignPaths; readonly client: ModelClient; readonly stop: AbortSignal; readonly concurrency: number; readonly report?: (line: object) => void }): Promise<{ readonly extracted: number; readonly skipped: number }> {
  const tasks = new Map(args.manifest.tasks.map(t => [t.id, t]));
  for (const path of [ledgerPath(args.paths), agentRowsPath(args.paths)]) if (await repairTail(path)) args.report?.({ repairedTornTail: path });
  const done = new Set((await readRows(agentRowsPath(args.paths))).map(callKey));
  // An open model attempt may have been served and billed; it is reported, never resent.
  const unresolved = spentSoFar(await readLedger(ledgerPath(args.paths))).unresolved;
  const raw = (await readRows(rawRowsPath(args.paths))).filter(r => { const t = tasks.get(r.taskId); return t && hasAgentUnit(t.kind) && !done.has(callKey(r)) && !unresolved.has(`${callKey(r)}|agent`); });
  const stats = { extracted: 0, skipped: 0 };
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = chain.then(work); chain = next.catch(() => undefined); return next; };
  const one = async (row: OutcomeRow) => {
    const task = tasks.get(row.taskId);
    if (!task || args.stop.aborted) return;
    const key = `${callKey(row)}|agent`;
    const base = { ...row, evaluation: { kind: 'agent' as const, model: ANSWER_MODEL } };
    // A provider error leaves the agent nothing to read; the unit is graded from the error, with no model call.
    if (row.outcome.kind === 'error') { await serial(() => append(agentRowsPath(args.paths), outcomeRowSchema.parse({ ...base, answer: { kind: 'none' } }))); stats.extracted++; return; }
    const messages = extractionMessages(task, row.outcome);
    const evidence = truncateOutput(row.outcome);
    const tools = [neutralTool('scrape')];
    const estimate = args.client.estimate({ messages, tools });
    const attempt = randomUUID();
    // Check and reserve in one serialized step, so concurrent workers see each other's in-flight estimates.
    const allowed = await serial(async () => {
      const spent = spentSoFar(await readLedger(ledgerPath(args.paths)));
      const providers = [...spent.providerUsd.values()].reduce((a, b) => a + b, 0);
      const model = spent.modelUsd + spent.modelReservedUsd + estimate;
      const ok = model <= args.config.capUsd.model + 1e-9 && providers + model <= args.config.capUsd.total + 1e-9;
      await append(ledgerPath(args.paths), ok
        ? { kind: 'model-dispatch', key, attempt, at: new Date().toISOString(), reservedUsd: estimate } satisfies LedgerEvent
        : { kind: 'skip', key, at: new Date().toISOString(), reason: 'model cap' } satisfies LedgerEvent);
      return ok;
    });
    if (!allowed) { stats.skipped++; return; }
    let answer: OutcomeRow['answer'] = { kind: 'none' };
    let event: LedgerEvent = { kind: 'model', key, attempt, at: new Date().toISOString(), estimatedUsd: estimate, usd: 0, inputTokens: 0, outputTokens: 0, ms: 0, outcome: 'error', truncated: evidence.truncated, evidenceSha256: sha256(evidence.text) };
    try {
      const r = await args.client.complete({ messages, tools, forceAnswer: true, signal: AbortSignal.any([args.stop, AbortSignal.timeout(90_000)]) });
      event = { ...event, usd: r.call.modelUsd, inputTokens: r.call.inputTokens, outputTokens: r.call.outputTokens, ms: r.call.ms, outcome: 'ok' };
      try { answer = { kind: 'extracted', model: ANSWER_MODEL, value: parseAnswer(r.message.content ?? '', task) }; }
      catch { event = { ...event, outcome: 'unparseable-answer' }; }
    } catch (e) { event = { ...event, outcome: `error: ${e instanceof Error ? e.message.slice(0, 120) : 'unknown'}` }; }
    if (event.outcome.startsWith('error')) { stats.skipped++; await serial(() => append(ledgerPath(args.paths), event)); args.report?.({ key, model: event.outcome }); return; }
    await serial(async () => { await append(agentRowsPath(args.paths), outcomeRowSchema.parse({ ...base, answer })); await append(ledgerPath(args.paths), event); });
    stats.extracted++;
    args.report?.({ key, answer: answer.kind === 'extracted' ? answer.value : null, usd: event.usd });
  };
  const queue = [...raw];
  await Promise.all(Array.from({ length: args.concurrency }, async () => { for (let r = queue.shift(); r; r = queue.shift()) await one(r); }));
  await chain;
  return stats;
}

/** Rows for publication: the body is replaced by its hash and size; nothing private leaves raw-private. */
export function publicRow(row: OutcomeRow): object {
  const { outcome, ...rest } = row;
  const body = outcome.kind === 'ok' ? (outcome.data.track === 'scrape' ? outcome.data.markdown : '') : outcome.nativeErrorBody ?? '';
  const slim = outcome.kind === 'ok'
    ? { kind: 'ok', ms: outcome.ms, billing: outcome.billing, finalUrl: outcome.data.track === 'scrape' ? outcome.data.finalUrl : null }
    : { kind: 'error', error: outcome.error, message: outcome.message, status: outcome.status, ms: outcome.ms, billing: outcome.billing };
  return { ...rest, outcome: slim, body: { sha256: sha256(body), chars: body.length, origin: outcome.kind === 'ok' ? 'scrape-markdown' : 'native-error-body' } };
}

export const writeJson = (path: string, value: unknown) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
export { unitKey };
