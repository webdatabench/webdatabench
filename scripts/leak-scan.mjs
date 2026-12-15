#!/usr/bin/env node
// Fails on shapes that should never be in a public repo: private network
// addresses, internal host names, cloud credential shapes and links to private
// repositories. Runs in CI on every pull request and before every push.
//
//   node scripts/leak-scan.mjs            scan every tracked file
//   node scripts/leak-scan.mjs FILE...    scan the named files
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const RULES = [
  ['private-ipv4', /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/],
  ['internal-host', /\b[a-z0-9-]+\.(?:internal|local|lan|corp|intra)\b(?![-.\w])/i],
  ['aws-internal-host', /\b[a-z0-9.-]+\.(?:compute\.internal|elb\.amazonaws\.com|rds\.amazonaws\.com)\b/i],
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['private-repo-link', /github\.com\/[\w.-]+\/[\w.-]*-private\b/i],
  ['bearer-literal', /\bBearer\s+[A-Za-z0-9._-]{24,}\b/],
];

// Example and test values that look like a rule but are not.
const ALLOW = [/\b10\.0\.0\.0\/8\b/, /\b192\.168\.0\.0\/16\b/, /\b172\.16\.0\.0\/12\b/, /localhost\.local\b/, /\bfixture\.local\b/, /Bearer test-[\w-]+/];

const SKIP = [/^results\//, /^tasks\/cache\//, /(^|\/)package-lock\.json$/, /(^|\/)bun\.lock$/, /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|pdf)$/i];

function files() {
  const args = process.argv.slice(2);
  if (args.length) return args;
  return execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

let hits = 0;
for (const file of files()) {
  if (SKIP.some((r) => r.test(file))) continue;
  let text;
  try {
    if (statSync(file).size > 2_000_000) continue;
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (ALLOW.some((r) => r.test(line))) return;
    for (const [id, re] of RULES) {
      const m = line.match(re);
      if (m) {
        hits++;
        const shown = m[0].slice(0, 4) + '*'.repeat(Math.max(0, m[0].length - 4));
        console.log(`${file}:${i + 1}  ${id}  ${shown}`);
      }
    }
  });
}
if (hits) {
  console.log(`leak-scan: ${hits} hit(s)`);
  process.exit(2);
}
console.log('leak-scan: clean');
