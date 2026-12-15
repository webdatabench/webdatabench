// One entry per provider: the request for each track and where its answer sits in the response.
// Settings come from the provider's public docs and are fixed before its first call. To run another
// provider, add an entry here and its settings to docs/V3-PROBES.md.
import { z } from 'zod';
import type { CacheSetting, Extraction, ProbeName } from './pages.ts';

export interface ProbeCall { readonly probe: ProbeName; readonly url: string; readonly cache: CacheSetting; readonly extraction?: Extraction }
export interface PageAnswer {
  readonly content: string;
  readonly extracted: unknown;
  /** The page's own failure, reported inside a successful API response. */
  readonly failure: { readonly status: number | null; readonly message: string } | null;
  readonly usd: number;
}
export interface ProbeProvider {
  readonly id: string;
  readonly origin: string;
  /** The environment variable that holds the key. */
  readonly key: string;
  readonly costBasis: 'reported' | 'list-price';
  readonly sources: readonly string[];
  readonly request: (call: ProbeCall) => { readonly path: string; readonly body: { readonly [key: string]: unknown } };
  readonly read: (body: unknown) => PageAnswer;
  /** Says why a track cannot be measured on this account (its plan does not include the endpoint), or null for an ordinary answer. */
  readonly notOnAccount: (status: number, body: string) => string | null;
}

/** The same instruction for every page and provider; the fields are described in the schema. */
export const EXTRACTION_PROMPT = 'Fill in the fields of the schema from what this page says. Use null for a field the page does not state.';

const spiderPage = z.array(z.object({
  content: z.string().nullish(), status: z.number().nullish(), error: z.string().nullish(),
  costs: z.object({ total_cost: z.number().nonnegative() }).nullish(),
  metadata: z.object({ extracted_data: z.unknown() }).nullish(),
})).min(1);

const spider: ProbeProvider = {
  id: 'spider', origin: 'https://api.spider.cloud', key: 'SPIDER_API_KEY', costBasis: 'reported',
  sources: ['https://spider.cloud/llms.txt', 'https://spider.cloud/llms-full.txt', 'https://spider.cloud/docs/api', 'https://spider.cloud/api/scrape.md', 'https://spider.cloud/openapi.yaml'],
  request: ({ probe, url, cache, extraction }) => {
    switch (probe) {
      case 'speed': return { path: '/scrape', body: { url, return_format: 'markdown', request: 'http' } };
      case 'rendering': return { path: '/scrape', body: { url, return_format: 'markdown', request: 'browser' } };
      case 'fidelity': return { path: '/scrape', body: { url, return_format: 'markdown', filter_output_main_only: true } };
      case 'freshness': return { path: '/scrape', body: { url, return_format: 'markdown', ...(cache === 'matrix' ? { cache: false } : {}) } };
      case 'extraction': return { path: '/ai/scrape', body: { url, prompt: EXTRACTION_PROMPT, extraction_schema: { name: extraction?.name, schema: extraction?.schema } } };
      default: { const exhaustive: never = probe; return exhaustive; }
    }
  },
  read: body => {
    const page = spiderPage.parse(body)[0];
    if (!page) throw new Error('empty response');
    const status = page.status ?? null;
    return {
      content: page.content ?? '', extracted: page.metadata?.extracted_data, usd: page.costs?.total_cost ?? 0,
      failure: page.error || (status !== null && status >= 400) ? { status, message: page.error || `page status ${status}` } : null,
    };
  },
  notOnAccount: (status, body) => (status === 402 && body.includes('ai_subscription_required') ? "schema extraction needs a paid AI plan that the bench's account does not have" : null),
};

export const probeProviders: Readonly<Record<string, ProbeProvider>> = { spider };
