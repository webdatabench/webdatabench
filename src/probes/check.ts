// The pass rules, one per page family. A page passes only when every check on it passes.
// docs/V3-PROBES.md states each rule in words; it was committed before the first provider call.
import { isDeepStrictEqual } from 'node:util';
import { fencedBlocks, markdownH1s, pipeTables } from '../expansion/markdown.ts';
import type { Check } from '../expansion/text.ts';
import { siteOf, type ProbePage } from './pages.ts';

const unescapeMarkdown = (s: string): string => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
const LINK = /(!?)\[((?:\\.|[^\]\\])*)\]\(\s*<?((?:\\.|[^)\s>\\])*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
/** Link text and target of every inline Markdown link, images left out. */
export const markdownLinks = (markdown: string): { text: string; target: string }[] =>
  [...markdown.matchAll(LINK)].filter(m => !m[1]).map(m => ({ text: inline(m[2] ?? ''), target: unescapeMarkdown(m[3] ?? '') }));
/** Emphasis, code ticks and backslash escapes are formatting; everything else in the text is content. HTML entities are not decoded. */
const inline = (s: string): string => unescapeMarkdown(s.replace(/(?<!\\)[*`]/g, '')).replace(/\s+/g, ' ').trim();
/** What a reader sees on one line: images and link targets removed, so an answer that appears only inside a URL does not count. */
export const visibleText = (markdown: string): string => inline(markdown.replace(LINK, (_, image: string, text: string) => (image ? ' ' : text)));

const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The value as a whole: not the tail or head of a longer word or number. */
const whole = (source: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}]|\\d[.,])${source}(?![\\p{L}\\p{N}]|[.,]\\d)`, 'u');
export const hasValue = (text: string, value: string): boolean => whole(literal(value)).test(text);
/** Values that belong together, in order, with only punctuation, symbols or spaces between them. */
export const hasRow = (text: string, parts: readonly string[]): boolean => whole(parts.map(literal).join('[^\\p{L}\\p{N}]{1,12}')).test(text);

const present = (text: string, name: string, value: string): Check => ({ name, pass: hasValue(text, value), note: value });
const row = (text: string, name: string, parts: readonly string[]): Check => ({ name, pass: hasRow(text, parts), note: parts.join(' | ') });
const absent = (text: string, value: string): Check => ({ name: 'absent', pass: !text.includes(value), note: value });
const missing = (what: string): never => { throw new Error(`page source has no ${what}`); };

/** Headings outside code fences (ATX and setext), with their line numbers. */
export function headings(markdown: string): { text: string; line: number }[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const fenced = new Set(fencedBlocks(markdown).flatMap(b => Array.from({ length: b.end - b.start + 1 }, (_, i) => b.start + i)));
  return lines.flatMap((line, i) => {
    if (fenced.has(i)) return [];
    const atx = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1];
    if (atx) return [{ text: visibleText(atx), line: i }];
    return line.trim() && !line.includes('|') && /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[i + 1] ?? '') ? [{ text: visibleText(line), line: i }] : [];
  });
}
/** A Markdown pipe table whose non-empty rows are exactly these, in this order. The source tables have no header cells, so either row position counts. */
function tableCheck(markdown: string, expected: readonly (readonly string[])[]): Check {
  const tables = pipeTables(markdown).map(t => [t.header, ...t.rows].map(r => r.map(visibleText)).filter(r => r.some(Boolean)));
  return { name: 'table', pass: tables.some(t => isDeepStrictEqual(t, expected)), note: `${tables.length} pipe table(s) in the output; expected ${expected.length} rows of ${expected[0]?.length ?? 0} cells` };
}

function checkSpeed(page: ProbePage, markdown: string): Check[] {
  const data = siteOf(page), text = visibleText(markdown);
  switch (page.family) {
    case 'product': {
      const p = data.products.find(x => x.path === page.path) ?? missing(page.path);
      return [present(text, 'name', p.name), present(text, 'price', p.price), present(text, 'stock', p.stock), present(text, 'sku', p.sku), ...Object.entries(p.specs).map(([k, v]) => row(text, k, [k, v])), present(text, 'rating', p.review)];
    }
    case 'docs': {
      const d = data.docs.find(x => x.path === page.path) ?? missing(page.path);
      return [present(text, 'title', d.title), row(text, 'version', ['Tools version', d.version]), ...d.commands.map(c => present(text, `command ${c.platform}`, c.command)), ...d.migration.map((m, i) => present(text, `step ${i + 1}`, m))];
    }
    case 'blog': {
      const b = data.posts.find(x => x.path === page.path) ?? missing(page.path);
      return [present(text, 'title', b.title), present(text, 'date', b.date), present(text, 'author', b.author), row(text, 'tags', ['Tags', ...b.tags])];
    }
    case 'pricing': return data.tiers.map(t => row(text, `plan ${t.name}`, [t.name, t.price, String(t.devices)]));
    case 'category': {
      const [path, query] = page.path.split('?page=');
      const n = Number(query);
      return data.products.filter(p => p.category === path?.split('/').at(-1)).slice((n - 1) * 5, n * 5).map(p => row(text, p.name, [p.name, p.price]));
    }
    default: return missing(`speed family ${page.family}`);
  }
}

function checkRendering(page: ProbePage, markdown: string): Check[] {
  const { special } = siteOf(page);
  const values: Readonly<Record<string, string>> = { js: special.js, lazy: special.lazy, iframe: special.iframe, shadow: special.shadow };
  return [present(visibleText(markdown), 'rendered value', values[page.family] ?? missing(page.family))];
}

/** Text of the cookie page that is not its content: the cookie notice, the support directory, the header, the side rail and the footer. */
export const BOILERPLATE = ['We use essential cookies', 'Accept essential cookies', 'Support directory', 'Journal', 'Developers', 'Service resources', 'Field engineering and support', 'Site map'] as const;
function checkFidelity(page: ProbePage, markdown: string): Check[] {
  const data = siteOf(page), text = visibleText(markdown);
  switch (page.family) {
    case 'docs': {
      const d = data.docs.find(x => x.path === page.path) ?? missing(page.path);
      const heads = headings(markdown), blocks = fencedBlocks(markdown);
      const items = markdown.split('\n').flatMap(l => { const m = /^\s*(\d+)[.)]\s+(.+)$/.exec(l); return m ? [[Number(m[1]), visibleText(m[2] ?? '')]] : []; });
      return [
        { name: 'title heading', pass: markdownH1s(markdown).includes(d.title), note: d.title },
        ...d.commands.map(c => ({ name: `code block ${c.platform}`, pass: blocks.some(b => b.code.trim() === c.command && heads.findLast(h => h.line < b.start)?.text === c.platform), note: c.command })),
        { name: 'numbered steps', pass: isDeepStrictEqual(items, d.migration.map((m, i) => [i + 1, m])), note: `${items.length} numbered line(s); expected ${d.migration.length}` },
      ];
    }
    case 'product-table': {
      const p = data.products.find(x => x.path === page.path) ?? missing(page.path);
      return [tableCheck(markdown, Object.entries(p.specs))];
    }
    case 'pricing-table': return [tableCheck(markdown, [['Plan', 'Price', 'Devices'], ...data.tiers.map(t => [t.name, t.price, String(t.devices)])])];
    case 'links': {
      const links = markdownLinks(markdown), root = page.url.slice(0, -page.path.length);
      return data.docs.filter(d => d.path.startsWith(`${page.path}/`)).map(d => {
        const got = links.filter(l => l.text === d.title);
        return { name: `link ${d.title}`, pass: got.some(l => l.target === root + d.path), note: got[0] ? `got ${got[0].target}` : 'no link with this text' };
      });
    }
    case 'boilerplate': return [present(text, 'dispatch reference', data.special.cookie), ...BOILERPLATE.map(b => absent(text, b)), { name: 'no links', pass: markdownLinks(markdown).length === 0, note: `${markdownLinks(markdown).length} link(s); the content has none` }];
    case 'deep-page': {
      const heads = headings(markdown).filter(h => /^Procedure \d+$/.test(h.text));
      const start = heads.find(h => h.text === 'Procedure 370')?.line, end = heads.find(h => h.text === 'Procedure 371')?.line;
      return [
        { name: 'all 400 procedures', pass: isDeepStrictEqual(heads.map(h => h.text), Array.from({ length: 400 }, (_, i) => `Procedure ${i + 1}`)), note: `${heads.length} procedure headings` },
        { name: 'archive reference under procedure 370', pass: start !== undefined && end !== undefined && hasValue(visibleText(markdown.replace(/\r\n?/g, '\n').split('\n').slice(start, end).join('\n')), data.special.long), note: data.special.long },
      ];
    }
    case 'accents': return [`La estación de servicio asignada es ${data.special.nonEnglish}.`, 'Guarde este código para solicitar asistencia técnica.'].map((s, i) => ({ name: `sentence ${i + 1}`, pass: text.includes(s), note: s }));
    default: return missing(`fidelity family ${page.family}`);
  }
}

/** Every schema field must equal the page's value, with the schema's type. Extra keys are ignored; a missing key fails. */
function checkExtraction(page: ProbePage, extracted: unknown): Check[] {
  const expected = page.extraction?.expected ?? missing('extraction schema');
  const got: Readonly<Record<string, unknown>> | null = typeof extracted === 'object' && extracted !== null && !Array.isArray(extracted) ? Object.fromEntries(Object.entries(extracted)) : null;
  return Object.entries(expected).map(([name, value]) => {
    const actual = got?.[name];
    return { name, pass: got !== null && Object.hasOwn(got, name) && isDeepStrictEqual(actual, value), note: got === null ? 'no extracted object' : `got ${JSON.stringify(actual)?.slice(0, 300) ?? 'nothing'}; expected ${JSON.stringify(value)}` };
  });
}

/** The revision printed on the freshness page, or null when the output has none. */
export function revisionIn(markdown: string): number | null {
  const m = /Service revision:\s*(\d+)(?!\d)/.exec(visibleText(markdown));
  return m ? Number(m[1]) : null;
}
export const WINDOW_MS = 600_000;
export const windowAt = (ms: number): number => Math.floor(ms / WINDOW_MS);

export interface Answer { readonly content: string; readonly extracted: unknown; readonly startedAtMs: number }
export function checkPage(page: ProbePage, answer: Answer): Check[] {
  // Line ends are not content: the same page with CRLF must score the same.
  const content = answer.content.replace(/\r\n?/g, '\n');
  switch (page.probe) {
    case 'speed': return checkSpeed(page, content);
    case 'rendering': return checkRendering(page, content);
    case 'fidelity': return checkFidelity(page, content);
    case 'freshness': {
      const got = revisionIn(content), want = windowAt(answer.startedAtMs);
      return [{ name: 'current revision', pass: got === want, note: `got ${got ?? 'none'}; expected ${want}` }];
    }
    case 'extraction': return checkExtraction(page, answer.extracted);
    default: { const exhaustive: never = page.probe; return exhaustive; }
  }
}
