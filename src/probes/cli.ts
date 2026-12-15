// Runs the v3 provider probes against one provider. docs/V3-PROBES.md has the page list and the pass rules.
//
//   node --experimental-strip-types src/probes/cli.ts pages --campaign 20261215b
//   node --experimental-strip-types src/probes/cli.ts run --campaign 20261215b --provider spider --out results/<run> [--probes speed,rendering] [--earlier results/<run>]
//   node --experimental-strip-types src/probes/cli.ts report --campaign 20261215b --provider spider --out results/<run> [--earlier results/<run>]
//
// --earlier names the run before this one for the same provider; the summaries then say so.
//
// The provider's key comes from its environment variable (src/probes/providers.ts).
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { allPages, familyCounts, isCampaign, pagesOf, PROBES, type ProbeName } from './pages.ts';
import { probeProviders, type ProbeProvider } from './providers.ts';
import { CALL_TIMEOUT_MS, MAX_USD, readCalls, roundTrips, runProbe } from './run.ts';
import { percentile, summarize, type SeparateRun } from './summary.ts';

const write = (path: string, value: unknown) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

export const separateRun = (dates: readonly string[], earlier: string | null): SeparateRun => ({
  date: `Run on ${[...new Set(dates.map(d => d.slice(0, 10)))].join(' and ')} UTC.${earlier ? ` This run repeats all five tracks with new seeds, after the provider changed its product following its run on ${earlier}. Every run is published.` : ''} OpenCore ran the other providers on 2026-11-30 and 2026-12-02.`,
  pages: "The same test site and the same number of pages of each type, from new seeds. OpenCore's own page list was never published.",
  checker: 'Our own script, with pass rules written from the published wording before the first call. OpenCore did not publish its script.',
  client: 'Called from a different computer and network than OpenCore used, so call times are not a like for like comparison.',
});

function manifestOf(provider: ProbeProvider, campaign: string) {
  const pages = allPages(campaign);
  return {
    campaign, provider: provider.id, preregistration: 'docs/V3-PROBES.md', limits: { callTimeoutMs: CALL_TIMEOUT_MS, maxUsd: MAX_USD, retries: 0 }, sources: provider.sources,
    pagesSha256: createHash('sha256').update(JSON.stringify(pages)).digest('hex'),
    counts: Object.fromEntries(PROBES.map(p => [p, familyCounts(pagesOf(p, campaign))])),
    requests: pages.map(p => { const r = provider.request({ probe: p.probe, url: p.url, cache: p.change?.setting ?? 'provider-default', extraction: p.extraction }); return { id: p.id, family: p.family, path: r.path, body: r.body }; }),
    roundTripMs: [] as { at: string; before: string; samples: number[]; median: number }[],
  };
}

async function main(argv: readonly string[]): Promise<void> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: [...rest], options: { provider: { type: 'string' }, out: { type: 'string' }, probes: { type: 'string' }, campaign: { type: 'string' }, earlier: { type: 'string' } } });
  const { campaign } = values;
  if (!campaign || !isCampaign(campaign)) throw new Error('--campaign must be a date and a letter, such as 20261215b');
  if (command === 'pages') { process.stdout.write(`${JSON.stringify(allPages(campaign), null, 2)}\n`); return; }
  if (command !== 'run' && command !== 'report') throw new Error('use pages, run or report');
  const provider = probeProviders[values.provider ?? ''];
  if (!provider) throw new Error(`--provider must be one of ${Object.keys(probeProviders).join(', ')}`);
  if (!values.out) throw new Error(`${command} needs --out`);
  const dir = values.out, manifestPath = join(dir, 'manifest.json');
  const probes = (values.probes?.split(',') ?? [...PROBES]).map((p): ProbeName => { const found = PROBES.find(x => x === p); if (!found) throw new Error(`unknown probe ${p}`); return found; });
  const earlier = values.earlier ? (await readCalls(values.earlier))[0]?.startedAt.slice(0, 10) ?? null : null;
  if (values.earlier && !earlier) throw new Error('--earlier has no calls');
  const planned = manifestOf(provider, campaign);
  await mkdir(dir, { recursive: true });
  if (!existsSync(manifestPath)) await write(manifestPath, planned);
  const manifest: typeof planned = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.pagesSha256 !== planned.pagesSha256 || JSON.stringify(manifest.requests) !== JSON.stringify(planned.requests)) throw new Error('the pages or requests changed since this run started');
  if (command === 'run') {
    const ctx = { provider, campaign, dir, privateDir: join('results', 'raw-private', basename(dir)) };
    for (const probe of probes) {
      const samples = await roundTrips(provider.origin);
      manifest.roundTripMs.push({ at: new Date().toISOString(), before: probe, samples, median: percentile(samples, 0.5) });
      await write(manifestPath, manifest);
      await runProbe(probe, ctx, r => { process.stdout.write(`${r.id} ${r.pass ? 'pass' : 'MISS'} ${Math.round(r.ms)} ms $${r.usd.toFixed(6)} ${r.error ?? ''} ${r.checks.filter(c => !c.pass).map(c => c.name).join('; ')}\n`); });
    }
  }
  const calls = await readCalls(dir);
  for (const probe of probes) {
    const mine = calls.filter(c => c.probe === probe);
    if (mine.length) await write(join(dir, `${probe}.json`), summarize(probe, campaign, provider, calls, separateRun(mine.map(c => c.startedAt), earlier)));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
