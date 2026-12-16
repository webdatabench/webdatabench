// The probes set: the hosted test pages of the v3 provider probes (src/probes), one call each with the provider's
// preregistered request for that track, checked by the probes' own rules. Answers come from the page's seed.
// Freshness is left out: it waits on ten-minute page changes, so it belongs to `npm run probes`.
import { isDeepStrictEqual } from "node:util";
import { redact } from "../adapters/http.ts";
import { pagesOf, type ProbeName, type ProbePage } from "../probes/pages.ts";
import type { ProbeProvider } from "../probes/providers.ts";
import { callPage, type CallRow, type Fetch } from "../probes/run.ts";
import { notRun, type QuickLane, type QuickSet, type QuickTask, type TaskOutcome } from "./types.ts";

export const QUICK_PROBES = ["speed", "rendering", "fidelity", "extraction"] as const satisfies readonly ProbeName[];
export type QuickProbe = (typeof QUICK_PROBES)[number];
export const isQuickProbe = (p: string): p is QuickProbe => QUICK_PROBES.some((x) => x === p);

/** A quick check gets its own seeds: the day and the letter q, so its pages were never requested before that day. */
export const quickProbeCampaign = (now: Date): string => `${now.toISOString().slice(0, 10).replace(/-/g, "")}q`;

/** Whether a value sits somewhere in an extracted answer under another name. */
function heldElsewhere(extracted: unknown, name: string, value: unknown): boolean {
  if (value === null) return false;
  const walk = (node: unknown, key: string | null): boolean => {
    if (key !== null && key !== name && isDeepStrictEqual(node, value)) return true;
    if (Array.isArray(node)) return node.some((item) => walk(item, key));
    if (typeof node === "object" && node !== null) return Object.entries(node).some(([k, v]) => walk(v, k));
    return false;
  };
  return walk(extracted, null);
}

/** A probe miss in the quick check's vocabulary. Fidelity rules are about structure, so they keep their own names. */
export function probeReason(page: ProbePage, row: CallRow, extracted: unknown): string {
  if (row.error === "empty") return "empty-body";
  if (row.error) return row.httpStatus !== null && row.httpStatus >= 400 ? `status-${row.httpStatus}` : `error-${row.error}`;
  const failed = row.checks.filter((c) => !c.pass).map((c) => c.name.replace(/[\s,;:]+/g, "-"));
  if (page.probe === "fidelity") return `structure:${failed.join(",")}`;
  if (page.probe !== "extraction") return `key-absent:${failed.join(",")}`;
  const expected = page.extraction?.expected ?? {};
  const wrong = failed.filter((name) => heldElsewhere(extracted, name, expected[name]));
  const absent = failed.filter((name) => !wrong.includes(name));
  return [...(absent.length ? [`key-absent:${absent.join(",")}`] : []), ...(wrong.length ? [`wrong-field:${wrong.join(",")}`] : [])].join(";");
}

export function probesSet({ provider, providerId, campaign, probes, lane, fetch, timeoutMs }: { provider: ProbeProvider | undefined; providerId: string; campaign: string; probes: readonly QuickProbe[]; lane: QuickLane; fetch?: Fetch; timeoutMs?: number }): QuickSet {
  const id = "probes";
  if (lane !== "default") return notRun(id, "the probes send one preregistered request per track, the same on every lane; run them with --lane default");
  if (!provider) return notRun(id, `src/probes/providers.ts has no entry for ${providerId}; add its request for each track there`);
  // A track the account's plan does not include stops at the call that says so, as in src/probes/run.ts.
  const refused = new Map<ProbeName, string>();
  const key = { keySource: "seed", keyMoved: null } as const;
  const tasks = probes.flatMap((probe) =>
    pagesOf(probe, campaign).map((page): QuickTask => ({
      id: page.id,
      family: `${page.probe}/${page.family}`,
      run: async (ctx): Promise<TaskOutcome> => {
        if (refused.has(page.probe)) return { ...key, verdict: "n/a", reason: "not-on-account", call: null };
        const { row, raw } = await callPage(page, { provider, campaign, dir: "", privateDir: "", fetch, timeoutMs });
        const stored = raw ? await ctx.store(redact(raw)) : null;
        const call = { ms: Math.round(row.ms), status: row.outcome === "ok" ? ("ok" as const) : row.httpStatus, errorClass: row.error, usd: row.usd, costBasis: provider.costBasis, responseSha256: stored?.sha256 ?? null, privatePath: stored?.path ?? null };
        if (row.outcome === "not-on-account") {
          refused.set(page.probe, row.errorMessage ?? "not on this account");
          return { ...key, verdict: "n/a", reason: "not-on-account", call };
        }
        if (row.error === "network") return { ...key, verdict: "lost", reason: "error-network", call };
        if (row.pass) return { ...key, verdict: "pass", reason: null, call };
        let extracted: unknown;
        try {
          extracted = provider.read(JSON.parse(raw)).extracted;
        } catch {
          extracted = undefined;
        }
        return { ...key, verdict: "miss", reason: probeReason(page, row, extracted), call };
      },
    })),
  );
  return { id, status: "ready", tasks, serial: true, notes: [`Seeds wdb-${campaign}-<track>-<n> on the hosted test site; ${probes.join(", ")}. Freshness is not part of a quick check.`] };
}
