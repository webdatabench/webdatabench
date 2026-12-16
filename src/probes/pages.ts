// The page list of the v3 provider probes: one hosted page per call, with the answer derived from the seed.
// Nothing here knows a provider. docs/V3-PROBES.md states the same list and the pass rules in words.
import { categories, generateSite, sections, type SiteData } from '../../fixtures/site/src/data.ts';

export const SITE_ORIGIN = 'https://northstar-instruments.leoisadev.workers.dev';
export const PROBES = ['speed', 'rendering', 'fidelity', 'freshness', 'extraction'] as const;
export type ProbeName = (typeof PROBES)[number];
export type CacheSetting = 'provider-default' | 'matrix';
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export interface Extraction { readonly name: string; readonly schema: Json; readonly expected: { readonly [key: string]: Json } }

export interface ProbePage {
  readonly id: string;
  readonly probe: ProbeName;
  readonly family: string;
  readonly seed: string;
  readonly path: string;
  readonly url: string;
  readonly extraction?: Extraction;
  /** Freshness only: which ten-minute change this call belongs to, and whether it runs before or after it. */
  readonly change?: { readonly window: number; readonly setting: CacheSetting; readonly when: 'before' | 'after' };
}

/** A campaign is a run date and a letter. It is part of every seed, so each campaign gets pages with new values. */
export const isCampaign = (value: string): boolean => /^\d{8}[a-z]$/.test(value);
export const seedOf = (campaign: string, probe: ProbeName, n: number | string): string => `wdb-${campaign}-${probe}-${n}`;
const at = <T>(items: readonly T[], index: number): T => {
  const item = items[index];
  if (item === undefined) throw new Error(`no item ${index}`);
  return item;
};
function page(probe: ProbeName, family: string, seed: string, path: string, extra: Pick<ProbePage, 'extraction' | 'change'> = {}): ProbePage {
  const label = extra.change ? `${extra.change.setting}-w${extra.change.window}-${extra.change.when}` : `${family}-${seed.split('-').at(-1)}-${path.replace(/^\//, '').replace(/[^a-zA-Z0-9]+/g, '-')}`;
  return { id: `${probe}-${label}`, probe, family, seed, path, url: `${SITE_ORIGIN}/r/${seed}${path}`, ...extra };
}

function speed(campaign: string): ProbePage[] {
  return [1, 2, 3].flatMap(s => {
    const seed = seedOf(campaign, 'speed', s), data = generateSite(seed);
    return [
      ...[s, 20 + s, 40 + s].map(n => page('speed', 'product', seed, at(data.products, n - 1).path)),
      ...[s, 20 + s, 40 + s].map(n => page('speed', 'docs', seed, at(data.docs, n - 1).path)),
      ...[s, 30 + s].map(n => page('speed', 'blog', seed, at(data.posts, n - 1).path)),
      page('speed', 'pricing', seed, '/pricing'),
      page('speed', 'category', seed, `/store/category/${at(categories, s - 1)}?page=${s}`),
    ];
  });
}
const rendering = (campaign: string): ProbePage[] => [1, 2, 3, 4].flatMap(s => ['js', 'lazy', 'iframe', 'shadow'].map(kind => page('rendering', kind, seedOf(campaign, 'rendering', s), `/resources/${kind}`)));
function fidelity(campaign: string): ProbePage[] {
  return [1, 2, 3].flatMap(s => {
    const seed = seedOf(campaign, 'fidelity', s), data = generateSite(seed);
    return [
      page('fidelity', 'docs', seed, at(data.docs, 9 + s).path),
      page('fidelity', 'product-table', seed, at(data.products, 9 + s).path),
      page('fidelity', 'pricing-table', seed, '/pricing'),
      page('fidelity', 'links', seed, `/docs/${at(sections, s - 1)}`),
      page('fidelity', 'boilerplate', seed, '/resources/cookie'),
      page('fidelity', 'deep-page', seed, '/resources/long'),
      page('fidelity', 'accents', seed, '/resources/nonEnglish'),
    ];
  });
}

/** Windows 4 and 5 run only when an earlier one is excluded because a call crossed the ten-minute boundary. */
export const FRESHNESS_WINDOWS = 3;
export const FRESHNESS_SPARE_WINDOWS = 2;
/** Every window and cache setting has its own seed, so its first call is the first time anyone asks for that URL. */
export const freshnessPages = (window: number, campaign: string): ProbePage[] => (['before', 'after'] as const).flatMap(when => (['provider-default', 'matrix'] as const).map(setting =>
  page('freshness', 'revision', seedOf(campaign, 'freshness', `${setting === 'matrix' ? 'off' : 'default'}${window}`), '/resources/freshness', { change: { window, setting, when } })));

const object = (properties: { [key: string]: Json }): Json => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const field = (type: Json, description: string): Json => ({ type, description });
const list = (items: Json, description: string): Json => ({ type: 'array', description, items });
const usd = (price: string): number => Number(/^(\d+(?:\.\d+)?) USD/.exec(price)?.[1]);
const leading = (value: string): number => Number(/^\d+/.exec(value)?.[0]);
function extraction(campaign: string): ProbePage[] {
  return [1, 2, 3].flatMap(s => {
    const seed = seedOf(campaign, 'extraction', s), data = generateSite(seed);
    const product = at(data.products, 29 + s), units = at(data.products, 32 + s), absent = at(data.products, 35 + s);
    const post = at(data.posts, 9 + s), doc = at(data.docs, 29 + s), category = at(categories, s);
    const command = (platform: string) => doc.commands.find(c => c.platform === platform)?.command ?? '';
    const of = (family: string, path: string, name: string, schema: Json, expected: Extraction['expected']) => page('extraction', family, seed, path, { extraction: { name, schema, expected } });
    return [
      of('product', product.path, 'product', object({
        name: field('string', 'Product name'), price_usd: field('number', 'Price in US dollars'), in_stock: field('boolean', 'Whether the product is in stock'), sku: field('string', 'SKU'), rating: field('number', 'Average customer rating out of 5'),
      }), { name: product.name, price_usd: usd(product.price), in_stock: product.stock === 'In stock', sku: product.sku, rating: Number(product.review.split('/')[0]) }),
      of('units', units.path, 'specifications', object({
        weight_g: field('number', 'Weight in grams'), accuracy_ppm: field('number', 'Accuracy in parts per million'), voltage_v: field('number', 'Voltage in volts'),
      }), { weight_g: leading(units.specs.weight), accuracy_ppm: leading(units.specs.accuracy), voltage_v: leading(units.specs.voltage) }),
      of('not-on-page', absent.path, 'manufacturer_contact', object({
        product_name: field('string', 'Product name'), manufacturer_fax: field(['string', 'null'], "The manufacturer's fax number, or null if the page does not state one"),
      }), { product_name: absent.name, manufacturer_fax: null }),
      of('pricing-list', '/pricing', 'pricing', object({
        plans: list(object({ name: field('string', 'Plan name'), monthly_price_usd: field('number', 'Monthly price in US dollars'), devices: field('number', 'Number of devices included') }), 'Every plan on the page, in page order'),
      }), { plans: data.tiers.map(t => ({ name: t.name, monthly_price_usd: usd(t.price), devices: t.devices })) }),
      of('category-list', `/store/category/${category}?page=1`, 'category', object({
        products: list(object({ name: field('string', 'Product name, without the price'), price_usd: field('number', 'Price in US dollars') }), 'Every product listed on the page, in page order'),
      }), { products: data.products.filter(p => p.category === category).slice(0, 5).map(p => ({ name: p.name, price_usd: usd(p.price) })) }),
      of('article', post.path, 'article', object({
        title: field('string', 'Article title'), author: field('string', 'Author name'), published_date: field('string', 'Publication date as YYYY-MM-DD'), tags: list({ type: 'string' }, 'Every tag, in page order'),
      }), { title: post.title, author: post.author, published_date: post.date, tags: post.tags }),
      of('docs', doc.path, 'documentation', object({
        title: field('string', 'Article title'), tools_version: field('string', 'Documented tools version'), macos_command: field('string', 'Exact install command for macOS'), linux_command: field('string', 'Exact install command for Linux'), windows_command: field('string', 'Exact install command for Windows'),
      }), { title: doc.title, tools_version: doc.version, macos_command: command('macOS'), linux_command: command('Linux'), windows_command: command('Windows') }),
    ];
  });
}

export function pagesOf(probe: ProbeName, campaign: string): ProbePage[] {
  switch (probe) {
    case 'speed': return speed(campaign);
    case 'rendering': return rendering(campaign);
    case 'fidelity': return fidelity(campaign);
    case 'freshness': return Array.from({ length: FRESHNESS_WINDOWS }, (_, i) => freshnessPages(i + 1, campaign)).flat();
    case 'extraction': return extraction(campaign);
    default: { const exhaustive: never = probe; return exhaustive; }
  }
}
/** Every page a campaign may call, the spare freshness windows included. */
export const allPages = (campaign: string): ProbePage[] => [
  ...PROBES.flatMap(p => pagesOf(p, campaign)),
  ...Array.from({ length: FRESHNESS_SPARE_WINDOWS }, (_, i) => freshnessPages(FRESHNESS_WINDOWS + 1 + i, campaign)).flat(),
];
export function familyCounts(pages: readonly ProbePage[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const p of pages) counts[p.family] = (counts[p.family] ?? 0) + 1;
  return counts;
}
export const siteOf = (p: ProbePage): SiteData => generateSite(p.seed);
