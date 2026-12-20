import { z } from "zod";
import raw from "@/data/providers.json";
import sites from "@/data/provider-sites.json";

/** Each provider's adapter source and settings file in the repository. Written by scripts/campaigns.mts. */
const files = z.array(z.object({ id: z.string(), kind: z.string().nullable(), adapter: z.string().nullable(), settings: z.string().nullable() })).parse(raw);

export const providerFiles = (id: string) => files.find((f) => f.id === id) ?? { id, kind: null, adapter: null, settings: null };

/** Each provider's own home page, so a reader can go straight to the product the row measured. */
const homes = z
  .object({ checked: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), sites: z.record(z.string(), z.string().url().startsWith("https://")) })
  .parse(sites);

export const providerSites: Readonly<Record<string, string>> = homes.sites;
export const providerSite = (id: string): string | null => homes.sites[id] ?? null;
/** The host a reader sees, without the scheme or a leading www. */
export const siteHost = (url: string): string => new URL(url).hostname.replace(/^www\./, "");
