import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { v3, V3_RESULTS_DIR } from "@/lib/v3";

// scripts/v3-site-data.mjs run for real, from a scratch copy of the inputs it reads, with one input broken per test.
const repo = fileURLToPath(new URL("../../", import.meta.url));
const script = join(repo, "scripts/v3-site-data.mjs");
const OUT = "site/src/data/v3.json";
const readJson = (path: string): unknown => JSON.parse(readFileSync(join(repo, path), "utf8"));
const run = z.object({ campaign: z.string() }).parse(readJson(`${V3_RESULTS_DIR}/manifest.json`));
const freezeDir = `results/campaign-v3/${run.campaign}`;
// The committed v3.json names the rerun and the add-ons it was built with, so the arguments here are the ones that built it.
const rerun = v3.rerun;
const RERUN_DIR = rerun ? `results/${rerun.runId}` : null;
const ARGS = [V3_RESULTS_DIR, ...(rerun && RERUN_DIR ? [RERUN_DIR, rerun.provider] : []), ...v3.addons.flatMap((a) => ["--addon", `results/${a.runId}`, a.provider])];
const REDACTED = "results/campaign-v3/redacted-inputs.json";
const INPUTS = [
  `${V3_RESULTS_DIR}/manifest.json`,
  `${V3_RESULTS_DIR}/report/summary-v3.json`,
  `${V3_RESULTS_DIR}/windows.jsonl`,
  `${V3_RESULTS_DIR}/oracle.jsonl`,
  `${V3_RESULTS_DIR}/calls.jsonl`,
  `${V3_RESULTS_DIR}/results.jsonl`,
  `${V3_RESULTS_DIR}/raw.jsonl`,
  `${V3_RESULTS_DIR}/v3-rows.json`,
  freezeDir,
  "results/campaign-v3/settings-matrix.json",
  "results/campaign-v2/core-scrape.json",
  "site/src/data/results.json",
  "providers/v3-recommended",
  // The public export's list of frozen inputs it redacted; absent in the private tree.
  ...(existsSync(join(repo, REDACTED)) ? [REDACTED] : []),
  ...(rerun && RERUN_DIR
    ? [RERUN_DIR, `results/campaign-v3/${rerun.campaign}`, "results/campaign-v3/settings-matrix-v3.2.json"]
    : []),
  ...v3.addons.flatMap((a) => [`results/${a.runId}`, `results/campaign-v3/${a.campaign}`]),
] as const;

type Edit = (root: string) => void;

/** Copies the inputs into a fresh temp dir, applies `edit`, runs the script there and removes the dir. */
function generate(edit: Edit, args: readonly string[] = ARGS): { status: number | null; stderr: string; out: string | null } {
  const root = mkdtempSync(join(tmpdir(), "v3-site-data-"));
  try {
    for (const path of INPUTS) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      cpSync(join(repo, path), join(root, path), { recursive: true });
    }
    mkdirSync(join(root, dirname(OUT)), { recursive: true });
    edit(root);
    const r = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", timeout: 60_000, env: { ...process.env, NODE_NO_WARNINGS: "1" } });
    return { status: r.status, stderr: r.stderr, out: existsSync(join(root, OUT)) ? readFileSync(join(root, OUT), "utf8") : null };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const rewrite = (root: string, path: string, change: (text: string) => string): void => {
  const file = join(root, path);
  const before = readFileSync(file, "utf8");
  const after = change(before);
  assert.notEqual(after, before, `the edit to ${path} changed nothing`);
  writeFileSync(file, after);
};
const lines = (text: string): Record<string, unknown>[] =>
  text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => z.record(z.string(), z.unknown()).parse(JSON.parse(l)));
const jsonl = (rows: readonly Record<string, unknown>[]): string => rows.map((r) => `${JSON.stringify(r)}\n`).join("");

function refuses(edit: Edit, message: RegExp, args: readonly string[] = ARGS): void {
  const r = generate(edit, args);
  assert.equal(r.status, 1, `expected a refusal, got exit ${r.status}: ${r.stderr}`);
  assert.match(r.stderr, /^v3-site-data: refusing to write site\/src\/data\/v3\.json: /);
  assert.match(r.stderr, message);
  assert.doesNotMatch(r.stderr, /\n\s+at /, "a refusal prints one line, not a stack trace");
  assert.equal(r.out, null, "nothing is written on a refusal");
}

test("the committed inputs pass every check and rebuild the committed v3.json byte for byte", () => {
  const r = generate(() => {});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out, readFileSync(join(repo, OUT), "utf8"));
});

test("refuses frozen core tasks whose contents changed", () => {
  refuses((root) => rewrite(root, `${freezeDir}/core-tasks.json`, (t) => t.replace("Read this", "Read  this")), /core-tasks\.json does not match the freeze manifest's core sha256/);
});

test("refuses a controlled core whose contents changed", () => {
  const verdict = z.object({ coreFile: z.string() }).parse(readJson(`${freezeDir}/controls-verdict.json`));
  refuses((root) => rewrite(root, `${freezeDir}/${verdict.coreFile}`, (t) => t.replace("Read this", "Read  this")), /does not match controls-verdict\.json's coreSha256/);
});

test("refuses an empty oracle log", () => {
  refuses((root) => writeFileSync(join(root, V3_RESULTS_DIR, "oracle.jsonl"), ""), /oracle\.jsonl has no key fetch for window/);
});

test("refuses an oracle log missing one window's fetches", () => {
  refuses(
    (root) =>
      rewrite(root, `${V3_RESULTS_DIR}/oracle.jsonl`, (t) => {
        const rows = lines(t);
        const victim = rows.find((o) => o.kind === "oracle-fetch" && o.outcome === "ok");
        return jsonl(rows.filter((o) => o !== victim));
      }),
    /oracle\.jsonl key fetches for window .* do not match the window's close record/,
  );
});

test("refuses windows truncated to one task", () => {
  refuses(
    (root) =>
      rewrite(root, `${V3_RESULTS_DIR}/windows.jsonl`, (t) => {
        const rows = lines(t);
        return jsonl(rows.filter((w) => w.taskId === rows[0]?.taskId));
      }),
    /summary has \d+ eligible tasks, windows\.jsonl closes 1 of the \d+/,
  );
});

test("refuses a summary claiming 999 frozen tasks", () => {
  refuses((root) => rewrite(root, `${V3_RESULTS_DIR}/report/summary-v3.json`, (t) => t.replace(/"frozenCore": \d+/, '"frozenCore": 999')), /summary frozenCore is 999/);
});

test("refuses results missing an eligible task", () => {
  refuses(
    (root) =>
      rewrite(root, `${V3_RESULTS_DIR}/results.jsonl`, (t) => {
        const rows = lines(t);
        return jsonl(rows.filter((r) => r.taskId !== rows[0]?.taskId));
      }),
    /results\.jsonl has no \w+ row for eligible task/,
  );
});

/** Applies `change` to the first final-window row of a log whose task is eligible, by provider and lane. */
const editLogRow = (root: string, file: string, provider: string, change: (row: Record<string, unknown>) => void): void =>
  rewrite(root, `${V3_RESULTS_DIR}/${file}`, (t) => {
    const rows = lines(t);
    const rowsFile = z.object({ attempts: z.array(z.object({ taskId: z.string(), provider: z.string() }).passthrough()) }).passthrough().parse(readJson(`${V3_RESULTS_DIR}/v3-rows.json`));
    const taskId = rowsFile.attempts.find((a) => a.provider === provider)?.taskId;
    const victims = rows.filter((r) => r.provider === provider && r.taskId === taskId);
    // The last row for the task is the final window's.
    const victim = victims.at(-1);
    assert.ok(victim, `${file} has a ${provider} row for ${taskId}`);
    change(victim);
    return jsonl(rows);
  });

test("refuses a results.jsonl attempt with no success verdict", () => {
  refuses((root) => editLogRow(root, "results.jsonl", "contextdev", (r) => void delete r.success), /results\.jsonl contextdev \w+ row for .* has no success verdict/);
});

test("refuses a results.jsonl attempt whose field verdict differs from v3-rows.json", () => {
  refuses(
    (root) =>
      editLogRow(root, "results.jsonl", "contextdev", (r) => {
        const fields = z.array(z.object({ name: z.string(), pass: z.boolean() }).passthrough()).parse(r.fields);
        const first = fields[0];
        assert.ok(first);
        first.pass = !first.pass;
        r.fields = fields;
      }),
    /v3-rows\.json attempts are not the run's logs/,
  );
});

test("refuses a raw.jsonl call whose check differs from v3-rows.json", () => {
  refuses(
    (root) =>
      editLogRow(root, "raw.jsonl", "contextdev", (r) => {
        const call = z.object({ ms: z.number() }).passthrough().parse(r.call);
        call.ms += 1;
        r.call = call;
      }),
    /v3-rows\.json raw calls are not the run's logs/,
  );
});

test("refuses a rerun whose own manifest is not a v3 core run", () => {
  assert.ok(RERUN_DIR, "the committed v3.json was built with a rerun");
  refuses((root) => rewrite(root, `${RERUN_DIR}/manifest.json`, (t) => t.replace('"profile": "v3"', '"profile": "v2"')), /rerun .* fails the run checks: .* is not a v3 run/);
});

test("refuses a rerun whose windows were cut to one line from 2027", () => {
  assert.ok(RERUN_DIR, "the committed v3.json was built with a rerun");
  refuses(
    (root) =>
      rewrite(root, `${RERUN_DIR}/windows.jsonl`, (t) => {
        const first = lines(t)[0];
        assert.ok(first);
        return jsonl([{ ...first, at: "2027-01-01T00:00:00.000Z" }]);
      }),
    /rerun .* fails the run checks/,
  );
});

test("refuses a rerun whose oracle log is empty", () => {
  assert.ok(RERUN_DIR, "the committed v3.json was built with a rerun");
  refuses((root) => writeFileSync(join(root, RERUN_DIR, "oracle.jsonl"), ""), /rerun .* fails the run checks: oracle\.jsonl has no key fetch for window/);
});

const MATRIX_V32 = "results/campaign-v3/settings-matrix-v3.2.json";
/** The v3.2 matrix with `change` applied to its rows, as text. */
const changedMatrix = (root: string, change: (rows: Record<string, unknown>[]) => Record<string, unknown>[]): string => {
  const matrix = z.object({ providers: z.array(z.record(z.string(), z.unknown())) }).passthrough().parse(JSON.parse(readFileSync(join(root, MATRIX_V32), "utf8")));
  return `${JSON.stringify({ ...matrix, providers: change(matrix.providers) }, null, 2)}\n`;
};
const digest = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");

test("refuses a rerun whose frozen settings matrix changed after the freeze", () => {
  refuses(
    (root) => writeFileSync(join(root, MATRIX_V32), changedMatrix(root, (rows) => rows.map((r) => (r.provider === "browserbase" ? { ...r, allowRedirects: false } : r)))),
    /rerun .* fails the run checks: .*settings-matrix-v3\.2\.json changed since campaign \w+ froze/,
  );
});

test("accepts a redacted frozen input only when redacted-inputs.json names that exact redaction", () => {
  assert.ok(rerun, "the committed v3.json was built with a rerun");
  const pins = z.object({ inputs: z.record(z.string(), z.string()) }).passthrough().parse(readJson(`results/campaign-v3/${rerun.campaign}/freeze-manifest.json`));
  const frozenSha256 = pins.inputs[MATRIX_V32];
  assert.ok(frozenSha256, "the rerun froze the v3.2 matrix");
  // An add-on campaign that froze the same matrix pins its own bytes, so the redaction names each pin.
  const addonPins = v3.addons.map((a) => z.object({ inputs: z.record(z.string(), z.string()) }).passthrough().parse(readJson(`results/campaign-v3/${a.campaign}/freeze-manifest.json`)).inputs[MATRIX_V32]);
  const frozen = [...new Set([frozenSha256, ...addonPins.filter((p): p is string => typeof p === "string")])];
  const redact = (root: string, publicSha: (text: string) => string): void => {
    const text = changedMatrix(root, (rows) => rows.filter((r) => r.provider !== "jina"));
    writeFileSync(join(root, MATRIX_V32), text);
    writeFileSync(join(root, "results/campaign-v3/redacted-inputs.json"), JSON.stringify(frozen.map((sha) => ({ path: MATRIX_V32, frozenSha256: sha, publicSha256: publicSha(text), note: "test" }))));
  };
  const ok = generate((root) => redact(root, digest));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.out, readFileSync(join(repo, OUT), "utf8"));
  refuses((root) => redact(root, () => "0".repeat(64)), /settings-matrix-v3\.2\.json changed since campaign \w+ froze/);
});

test("refuses a rows file that relabels a frozen task", () => {
  refuses(
    (root) =>
      rewrite(root, `${V3_RESULTS_DIR}/v3-rows.json`, (t) => {
        const rows = z.object({ tasks: z.array(z.object({ label: z.string() }).passthrough()) }).passthrough().parse(JSON.parse(t));
        const task = rows.tasks.find((x) => x.label === "static");
        assert.ok(task, "the run has a static task");
        task.label = "protected";
        return JSON.stringify(rows);
      }),
    /v3-rows\.json has .* with label protected, the frozen task says static/,
  );
});

/** Parses the summary, applies `change` to it and writes it back. */
const editSummary = (root: string, change: (summary: Record<string, unknown>) => void): void =>
  rewrite(root, `${V3_RESULTS_DIR}/report/summary-v3.json`, (t) => {
    const summary = z.record(z.string(), z.unknown()).parse(JSON.parse(t));
    change(summary);
    return `${JSON.stringify(summary, null, 2)}\n`;
  });
const counted = z.object({ successes: z.number(), tasks: z.number(), rate: z.number().nullable() });

const resummaryRefusal = new RegExp(`${V3_RESULTS_DIR}/report/summary-v3\\.json is not what ${V3_RESULTS_DIR}/v3-rows\\.json gives`);

test("refuses a rows file that lost one graded agent attempt", () => {
  refuses(
    (root) =>
      rewrite(root, `${V3_RESULTS_DIR}/v3-rows.json`, (t) => {
        const rows = z.object({ attempts: z.array(z.unknown()) }).passthrough().parse(JSON.parse(t));
        rows.attempts = rows.attempts.slice(1);
        return JSON.stringify(rows);
      }),
    resummaryRefusal,
  );
});

test("refuses a summary whose String raw default score is one task higher than its rows", () => {
  refuses(
    (root) =>
      editSummary(root, (summary) => {
        const fairness = z.object({ entries: z.array(z.object({ provider: z.string(), lane: z.string(), raw: counted.passthrough() }).passthrough()) }).passthrough().parse(summary.fairness);
        const string = fairness.entries.find((e) => e.provider === "string" && e.lane === "default");
        assert.ok(string, "the committed summary has String's default lane");
        string.raw.successes += 1;
        summary.fairness = fairness;
      }),
    resummaryRefusal,
  );
});

test("refuses a rerun that names a provider it did not run", () => {
  assert.ok(rerun && RERUN_DIR, "the committed v3.json was built with a rerun");
  refuses(() => {}, /scores more than string/, [V3_RESULTS_DIR, RERUN_DIR, "string"]);
});

test("refuses a rerun whose campaign is not derived from this one", () => {
  assert.ok(rerun, "the committed v3.json was built with a rerun");
  refuses(
    (root) => {
      const path = `results/campaign-v3/${rerun.campaign}/freeze-manifest.json`;
      rewrite(root, path, (t) => t.replace(`"campaign": "${run.campaign}"`, '"campaign": "20261109e"'));
      // Re-pinned in the rerun's manifest, so the rerun passes its own checks and only the derivation is wrong.
      const digest = createHash("sha256").update(readFileSync(join(root, path))).digest("hex");
      rewrite(root, `${RERUN_DIR}/manifest.json`, (t) => t.replace(/"freezeManifestSha256": "[0-9a-f]{64}"/, `"freezeManifestSha256": "${digest}"`));
    },
    new RegExp(`${rerun.campaign} is not derived from ${run.campaign}`),
  );
});

test("refuses a summary whose Context.dev headline says 59/59 while v3-rows.json is unchanged", () => {
  refuses(
    (root) =>
      editSummary(root, (summary) => {
        const headline = z.array(z.object({ provider: z.string(), allFields: counted }).passthrough()).parse(summary.headline);
        const contextdev = headline.find((h) => h.provider === "contextdev");
        assert.ok(contextdev, "the committed summary scores contextdev");
        assert.notEqual(contextdev.allFields.successes, contextdev.allFields.tasks, "the committed Context.dev headline is not already perfect");
        contextdev.allFields.successes = contextdev.allFields.tasks;
        contextdev.allFields.rate = 1;
        summary.headline = headline;
      }),
    resummaryRefusal,
  );
});

test("refuses a summary whose per-label count disagrees with v3-rows.json", () => {
  refuses(
    (root) =>
      editSummary(root, (summary) => {
        const labels = z.array(z.object({ label: z.string(), providers: z.array(z.object({ provider: z.string() }).merge(counted).passthrough()) }).passthrough()).parse(summary.labels);
        const target = labels.flatMap((l) => l.providers).find((p) => p.successes > 0);
        assert.ok(target, "some label has a provider with a success");
        target.successes -= 1;
        summary.labels = labels;
      }),
    resummaryRefusal,
  );
});
