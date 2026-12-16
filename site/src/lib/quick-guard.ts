import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// `npm run quick` in the repository root writes a diagnostic: one provider call per task, checked by script, with no
// agent model. It is never a campaign result, so nothing it writes may reach a page. src/quick/label.ts in the root
// writes these two names; a root test keeps the two files equal.
export const QUICK_KIND = "quick-check-diagnostic";
export const QUICK_MARKER = "QUICK-CHECK-DIAGNOSTIC.json";

const refusal = (what: string) => new Error(`${what} is a quick check (npm run quick). A quick check is a diagnostic, not a campaign result, and it is never published. Take it out of the site's data.`);

/** Stops the build when parsed JSON says it is quick-check output. */
export function refuseQuickJson(value: unknown, what: string): void {
  if (typeof value === "object" && value !== null && "kind" in value && value.kind === QUICK_KIND) throw refusal(what);
}

/** Stops the build when a data folder, or any folder inside it, is a quick-check folder or holds one of its files. */
export function refuseQuickFolder(dir: string, what: string): void {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
  if (existsSync(join(dir, QUICK_MARKER))) throw refusal(what);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) refuseQuickFolder(path, `${what}/${entry.name}`);
    else if (entry.name.endsWith(".json") || entry.name.endsWith(".jsonl")) {
      const text = readFileSync(path, "utf8");
      let first: unknown = null;
      try {
        first = JSON.parse(entry.name.endsWith(".jsonl") ? (text.split("\n", 1)[0] ?? "") : text);
      } catch {
        // Not JSON: the reader that wants it reports that.
      }
      refuseQuickJson(first, `${what}/${entry.name}`);
    }
  }
}
