// Copies the SCB-16 live campaign summary into the site, unchanged except for formatting.
// Usage: node scripts/v21-site-data.mjs [campaignId]   (run `npm run v21:live -- report` first)
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { refuseQuickCheck } from '../src/quick/label.ts';
const id = process.argv[2] ?? 'v21-live-20261030';
// A quick check (`npm run quick`) is a diagnostic. Its summary is never read into site data.
refuseQuickCheck(`results/${id}/summary.json`);
const text = await readFile(`results/${id}/summary.json`, 'utf8');
const summary = JSON.parse(text);
if (summary.campaignId !== id) throw new Error(`summary is for ${summary.campaignId}, not ${id}`);
await writeFile('site/src/data/v21-live.json', `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ from: `results/${id}/summary.json`, sha256: createHash('sha256').update(text).digest('hex'), to: 'site/src/data/v21-live.json' }));
