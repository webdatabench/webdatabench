import { z } from "zod";
import raw from "@/data/providers.json";

/** Each provider's adapter source and settings file in the repository. Written by scripts/campaigns.mts. */
const files = z.array(z.object({ id: z.string(), kind: z.string().nullable(), adapter: z.string().nullable(), settings: z.string().nullable() })).parse(raw);

export const providerFiles = (id: string) => files.find((f) => f.id === id) ?? { id, kind: null, adapter: null, settings: null };
