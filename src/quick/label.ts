// What marks a quick check as a diagnostic, and the refusals that keep it out of results/ and off the site.
// site/src/lib/quick-guard.ts holds the same two names for the site's own build; a test keeps them equal.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const QUICK_KIND = "quick-check-diagnostic";
/** Written into every quick-check folder. Its presence alone makes a folder unpublishable. */
export const QUICK_MARKER = "QUICK-CHECK-DIAGNOSTIC.json";
export const QUICK_NOTICE =
  "Diagnostic only. A quick check makes one provider call per task and checks the response by script, with no agent model. It is not a campaign result, it is never ranked, and it is never published.";

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** A quick check never writes where campaign results or site data live. */
export function assertQuickOutput(repo: string, out: string): void {
  for (const reserved of ["results", "site"])
    if (isInside(join(repo, reserved), out))
      throw new Error(`--out ${out} is inside ${reserved}/, where campaign results and site data live. A quick check is a diagnostic: write it somewhere else, such as tmp/quick/.`);
}

function kindOf(file: string): unknown {
  try {
    if (statSync(file).size > 64_000_000) return null;
    const text = readFileSync(file, "utf8");
    const body: unknown = JSON.parse(file.endsWith(".jsonl") ? (text.split("\n", 1)[0] ?? "") : text);
    return typeof body === "object" && body !== null && "kind" in body ? body.kind : null;
  } catch {
    return null;
  }
}

/** Why `path` is quick-check output, or null: its folder (or one above it) holds the marker, or the file says so itself. */
export function quickCheckReason(path: string): string | null {
  const start = resolve(path);
  const isDir = existsSync(start) && statSync(start).isDirectory();
  if (!isDir && existsSync(start) && kindOf(start) === QUICK_KIND) return `${path} is a quick-check file`;
  for (let dir = isDir ? start : dirname(start); ; dir = dirname(dir)) {
    if (existsSync(join(dir, QUICK_MARKER))) return `${path} is in a quick-check folder (it holds ${QUICK_MARKER})`;
    if (dirname(dir) === dir) return null;
  }
}

/** Site data scripts call this on every input they are given, before they read it. */
export function refuseQuickCheck(path: string): void {
  const why = quickCheckReason(path);
  if (why) throw new Error(`${why}. ${QUICK_NOTICE}`);
}
