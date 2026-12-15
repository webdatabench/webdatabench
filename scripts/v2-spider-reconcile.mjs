// Matches Spider's v2 search, map and crawl runs to what Spider charged for them, the way
// results/measure-v2-string/reconciliation.json matched String's spend to its dashboard. Three records are compared:
//   the harness ledger   every provider call in each run's calls.jsonl, with the cost the response reported
//   the request log      GET https://api.spider.cloud/data/crawl_logs, the account's own record of each API call
//   the wallet           the balance read before and after each run (results/campaign-v2/<run>-wallet.json)
// Each call is matched to one log row by endpoint, request and order inside the run's time window. Spider's search
// responses report no cost, so the harness kept its reservation for them; the log row gives what each one was
// charged, and scripts/v2-spider-measure.mjs uses that as the billed cost of those calls.
//
//   node --experimental-strip-types scripts/v2-spider-reconcile.mjs [--drift-window <fromISO> <toISO>]
//   ... --tracks scrape --out results/measure-v2-spider-scrape/reconciliation.json     the later scrape run
// --drift-window may be given more than once, for each stretch of fetches that went through the proxy.
//
// Needs SPIDER_API_KEY. It calls only api.spider.cloud. The log holds every call on the account, so only the rows
// matched to these runs are written out.
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pricing } from '../src/adapters/pricing.ts';

const option = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const out = option('out') ?? 'results/measure-v2-spider/reconciliation.json';
const wantedTracks = (option('tracks') ?? 'search,map,crawl').split(',');
const USD_PER_CREDIT = pricing.spider.credit;
const ENDPOINT = { search: '/search', map: '/links', crawl: '/crawl', scrape: '/scrape' };
const runs = wantedTracks.flatMap(track => ['smoke', 'core'].map(kind => ({ track, kind, runId: `wb-v2-${kind}-${track}-spider-v1` })));
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const readLines = async path => (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
const key = process.env.SPIDER_API_KEY;
if (!key) throw Error('SPIDER_API_KEY is required');
const round = (n, places = 6) => Number(n.toFixed(places));
// The ledger keeps a query that parses as a URL in its encoded form; the log keeps the text as sent.
const norm = s => { let t = String(s ?? ''); try { t = decodeURIComponent(t); } catch { /* keep */ } return t.replace(/\s+/g, ' ').trim(); };

const ledger = [];
for (const run of runs) {
  if (!existsSync(join('results', run.runId, 'calls.jsonl'))) continue;
  const wallet = await readJson(`results/campaign-v2/${run.runId}-wallet.json`);
  const before = wallet.filter(w => w.phase === 'before');
  const after = wallet.filter(w => w.phase === 'after');
  if (!before.length || !after.length) { process.stderr.write(`${run.runId} has not finished; left out\n`); continue; }
  const calls = (await readLines(join('results', run.runId, 'calls.jsonl'))).filter(e => e.kind === 'provider' && e.provider === 'spider');
  ledger.push({ ...run, from: before[0].at, to: after.at(-1).at, wallet: { before: before[0].credits, after: after.at(-1).credits, sittings: before.length }, calls });
}
if (!ledger.length) throw Error('No Spider run found');

// Page back through the request log until it is older than the first run.
const first = ledger.map(r => r.from).sort()[0];
const logRows = [];
for (let page = 0; page < 60; page++) {
  const res = await fetch(`https://api.spider.cloud/data/crawl_logs?limit=1000&page=${page}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw Error(`request log HTTP ${res.status}`);
  const body = await res.json();
  const rows = body.data ?? [];
  logRows.push(...rows);
  if (!rows.length || !body.hasMore || rows.at(-1).time < first) break;
}
logRows.sort((a, b) => a.time.localeCompare(b.time));
const seen = new Set();
const mine = logRows.filter(r => { const id = `${r.time}|${r.api_endpoint}|${r.url}|${r.credits_used}`; if (seen.has(id)) return false; seen.add(id); return Object.values(ENDPOINT).includes(r.api_endpoint); });

const report = { checkedAt: new Date().toISOString(), source: 'GET https://api.spider.cloud/data/crawl_logs (the account\'s request log) and GET /data/credits (the wallet), read with the run\'s own key', usdPerCredit: USD_PER_CREDIT, runs: [], unreported: [] };
const used = new Set();
for (const run of ledger) {
  const slack = 5_000;
  const window = mine.filter(r => r.api_endpoint === ENDPOINT[run.track] && Date.parse(r.time) >= Date.parse(run.from) - slack && Date.parse(r.time) <= Date.parse(run.to) + slack);
  let logCredits = 0;
  let matched = 0;
  let reportedUsd = 0;
  let reservedUsd = 0;
  let unreportedCalls = 0;
  for (const call of run.calls) {
    const wanted = norm(run.track === 'search' ? call.request.query : run.track === 'scrape' ? call.request.url : call.request.site);
    const row = window.find(r => !used.has(r) && norm(r.url) === wanted);
    const reported = call.billing?.basis === 'reported';
    if (reported) reportedUsd += call.billing.usd; else { unreportedCalls++; reservedUsd += call.billing?.usd ?? 0; }
    if (!row) continue;
    used.add(row);
    matched++;
    const credits = Number(row.credits_used);
    logCredits += credits;
    if (!reported) report.unreported.push({ runId: run.runId, callId: call.callId, taskId: call.taskId, mode: call.mode, logStatus: row.status_code, credits: round(credits), usd: round(credits * USD_PER_CREDIT, 8) });
  }
  report.runs.push({
    runId: run.runId, track: run.track, from: run.from, to: run.to,
    ledger: { providerCalls: run.calls.length, failedCalls: run.calls.filter(c => c.status !== 'ok').length, reportedUsd: round(reportedUsd), callsWithNoReportedCost: unreportedCalls, reservedForThemUsd: round(reservedUsd) },
    requestLog: { rowsInWindow: window.length, matchedCalls: matched, credits: round(logCredits), usd: round(logCredits * USD_PER_CREDIT) },
    wallet: { before: run.wallet.before, after: run.wallet.after, usd: round((run.wallet.before - run.wallet.after) * USD_PER_CREDIT) },
  });
}
const sum = pick => round(report.runs.reduce((s, r) => s + pick(r), 0));
const calls = sum(r => r.ledger.providerCalls);
const matched = sum(r => r.requestLog.matchedCalls);
const logUsd = sum(r => r.requestLog.usd);
const reportedUsd = sum(r => r.ledger.reportedUsd);
const unreportedUsd = round(report.unreported.reduce((s, u) => s + u.usd, 0));
const walletUsd = sum(r => r.wallet.usd);
const windows = process.argv.flatMap((a, i) => (a === '--drift-window' ? [[process.argv[i + 1], process.argv[i + 2]]] : []));
let drift = null;
if (windows.length) {
  const rows = logRows.filter(r => r.api_endpoint === 'proxy' && windows.some(([from, to]) => r.time >= from && r.time <= to));
  const seenProxy = new Set();
  const unique = rows.filter(r => { const id = `${r.time}|${r.url}`; if (seenProxy.has(id)) return false; seenProxy.add(id); return true; });
  drift = { what: 'key drift check and reference page copies, fetched through the forward proxy on the same account', windows: windows.map(([from, to]) => ({ from, to })), proxyRowsInWindow: unique.length, upperBoundUsd: round(unique.reduce((s, r) => s + Number(r.credits_used), 0) * USD_PER_CREDIT), note: 'Other Web Data Bench runs may have used the proxy on this account in the same windows, so this is an upper bound.' };
}
report.totals = { providerCalls: calls, matchedToRequestLog: matched, requestLogUsd: logUsd, reportedInResponsesUsd: reportedUsd, chargedForCallsWithNoReportedCostUsd: unreportedUsd, walletDifferenceUsd: walletUsd, driftCheck: drift };
report.match = {
  calls: `${matched} of ${calls} provider calls have their row in the request log`,
  spendUsd: `${logUsd} in the request log = ${round(logUsd - unreportedUsd)} for calls whose response reported a cost (the responses reported ${reportedUsd}) + ${unreportedUsd} for calls whose response reported none`,
  wallet: `The balance fell by ${walletUsd} across the runs. Another Web Data Bench run drew on the same account while these ran, so the balance is an upper bound and the request log is the record.`,
};
report.summary = `Spider's request log holds a row for ${matched} of the ${calls} calls these runs made, and charged ${logUsd.toFixed(4)} USD for them. The responses themselves reported ${reportedUsd.toFixed(4)} USD${report.unreported.length ? `; ${report.unreported.length} calls reported no cost, and the log shows ${unreportedUsd.toFixed(4)} USD for those` : ''}. The account balance fell by ${walletUsd.toFixed(4)} USD between the first and last reading of each run. Other Web Data Bench runs draw on the same account, so the balance is an upper bound.${drift ? ` The key drift check and the reference page copies went through the forward proxy on the same account and cost at most ${drift.upperBoundUsd.toFixed(4)} USD.` : ''} reconciliation.json has each run.`;
await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ calls, matched, logUsd, reportedUsd, unreportedUsd, walletUsd, drift }));
