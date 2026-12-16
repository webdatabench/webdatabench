// Scores the stored response bodies again with the checker as it is now, and says what changed. It calls no provider and
// leaves calls.jsonl and the first summaries alone. It needs the bodies, which stay on the machine that ran the campaign.
//
//   node --experimental-strip-types src/probes/rescore.ts results/<run>
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { checkPage } from './check.ts';
import { freshnessPages, FRESHNESS_SPARE_WINDOWS, FRESHNESS_WINDOWS, pagesOf, PROBES } from './pages.ts';
import { probeProviders } from './providers.ts';
import { readCalls } from './run.ts';

async function main(dir: string | undefined): Promise<void> {
  if (!dir) throw new Error('name the results directory');
  const pages = new Map([...PROBES.flatMap(pagesOf), ...Array.from({ length: FRESHNESS_SPARE_WINDOWS }, (_, i) => freshnessPages(FRESHNESS_WINDOWS + 1 + i)).flat()].map(p => [p.id, p]));
  const tracks: Record<string, { calls: number; firstPass: number; rescoredPass: number }> = {};
  const changed: { id: string; first: boolean; rescored: boolean }[] = [];
  for (const row of await readCalls(dir)) {
    const page = pages.get(row.id), provider = probeProviders[row.provider];
    if (!page || !provider) throw new Error(`unknown page or provider: ${row.id}`);
    let pass = false;
    if (row.outcome === 'ok') {
      const raw = await readFile(join('results', 'raw-private', basename(dir), `${row.id}.json`), 'utf8');
      if (createHash('sha256').update(raw).digest('hex') !== row.responseSha256) throw new Error(`${row.id}: the stored body does not match its logged hash`);
      const answer = provider.read(JSON.parse(raw));
      pass = checkPage(page, { content: answer.content, extracted: answer.extracted, startedAtMs: Date.parse(row.startedAt) }).every(c => c.pass);
    }
    const track = (tracks[row.probe] ??= { calls: 0, firstPass: 0, rescoredPass: 0 });
    track.calls++;
    if (row.pass) track.firstPass++;
    if (pass) track.rescoredPass++;
    if (pass !== row.pass) changed.push({ id: row.id, first: row.pass, rescored: pass });
  }
  const result = { postHoc: true, tracks, changed };
  await writeFile(join(dir, 'rescore.json'), `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

main(process.argv[2]).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
