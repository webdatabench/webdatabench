import { z } from "zod";
import raw from "@/data/rate-limits.json";

/**
 * Rate limits read from each provider's own docs or pricing page, in data/rate-limits.json. `first` is the first paid
 * plan and `top` the highest one sold without a sales call. `printed` is the page's own wording, so a reader can check
 * `perMinute` against it. Limits on requests at once are kept apart, because they do not convert to a rate.
 */

const limit = z.object({ plan: z.string(), printed: z.string(), perMinute: z.number().int().positive() });
const atOnce = z.object({ plan: z.string(), requests: z.number().int().positive() });
const schema = z.object({
  checked: z.string().regex(/^\d{4}-\d\d-\d\d$/),
  perMinute: z.array(z.object({ provider: z.string(), first: limit, top: limit, url: z.url() })),
  atOnce: z.array(z.object({ provider: z.string(), first: atOnce, top: atOnce, url: z.url() })),
  unpublished: z.array(z.object({ provider: z.string(), url: z.url() })),
});

export type PerMinute = z.infer<typeof schema>["perMinute"][number];

const parsed = schema.parse(raw);
/** Highest plan first, then the higher first plan. */
export const rateLimits = { ...parsed, perMinute: parsed.perMinute.toSorted((a, b) => b.top.perMinute - a.top.perMinute || b.first.perMinute - a.first.perMinute) };
