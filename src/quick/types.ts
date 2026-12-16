// The quick check's row, task and set shapes. One row per task: the provider call the campaign would make first,
// checked by script against the key. No model is involved anywhere.
import { z } from "zod";
import { QUICK_KIND } from "./label.ts";

export const SET_IDS = ["v2-scrape", "v2-search", "v2-map", "v2-crawl", "v3-scrape", "probes"] as const;
export type SetId = (typeof SET_IDS)[number];
export const QUICK_LANES = ["default", "recommended"] as const;
export type QuickLane = (typeof QUICK_LANES)[number];

/**
 * `pass` and `miss` are the provider's. `n/a` is a task a script cannot decide (the campaign's raw mode leaves it out
 * too) or a call the provider's account does not include. `no-key` means the official source gave no key, so nothing
 * could be checked. `lost` is ours: the call never got an answer because of this machine's network. Only `pass` and
 * `miss` count in a score; a `lost` row is called again on resume.
 */
export const VERDICTS = ["pass", "miss", "n/a", "no-key", "lost"] as const;
export type Verdict = (typeof VERDICTS)[number];
/** Where the key came from: v2's frozen file, a fresh resolution of it, the v3 oracle at call time, or the page's seed. */
export const KEY_SOURCES = ["frozen", "refreshed", "live-oracle", "seed"] as const;
export type KeySource = (typeof KEY_SOURCES)[number];

const callSchema = z.object({
  ms: z.number().nonnegative(),
  /** `ok`, the failing HTTP status, or null when the call failed without one. */
  status: z.union([z.literal("ok"), z.number(), z.null()]),
  errorClass: z.string().nullable(),
  usd: z.number().nonnegative(),
  costBasis: z.enum(["reported", "list-price"]),
  /** SHA-256 of the stored body, and its path under the run's private folder. */
  responseSha256: z.string().nullable(),
  privatePath: z.string().nullable(),
});
export type CallRecord = z.infer<typeof callSchema>;

export const rowSchema = z.object({
  kind: z.literal(QUICK_KIND),
  set: z.enum(SET_IDS),
  taskId: z.string(),
  family: z.string(),
  provider: z.string(),
  lane: z.enum(QUICK_LANES),
  verdict: z.enum(VERDICTS),
  /** A short machine reason for anything but a pass. See reason.ts for the vocabulary. */
  reason: z.string().nullable(),
  keySource: z.enum(KEY_SOURCES),
  /** Whether the key is known to differ from the frozen one; null where that question has no meaning (probes). */
  keyMoved: z.boolean().nullable(),
  startedAt: z.string(),
  call: callSchema.nullable(),
});
export type QuickRow = z.infer<typeof rowSchema>;

export type TaskOutcome = Pick<QuickRow, "verdict" | "reason" | "keySource" | "keyMoved" | "call">;
export type Stored = { readonly sha256: string; readonly path: string };
export type TaskContext = {
  readonly signal: AbortSignal;
  /** Writes a body to the run's private folder and returns its hash and path for the row. */
  readonly store: (body: string) => Promise<Stored>;
};
export type QuickTask = { readonly id: string; readonly family: string; readonly run: (ctx: TaskContext) => Promise<TaskOutcome> };

export type QuickSet =
  | {
      readonly id: SetId;
      readonly status: "ready";
      readonly tasks: readonly QuickTask[];
      /** One call at a time, in order, for sets whose call times are compared with each other. */
      readonly serial: boolean;
      readonly notes: readonly string[];
    }
  | { readonly id: SetId; readonly status: "not-run"; readonly reason: string };

export const notRun = (id: SetId, reason: string): QuickSet => ({ id, status: "not-run", reason });
