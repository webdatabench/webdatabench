// A correct answer for every page, built offline from the site's source. The tests use it to show that each page can be
// passed and that each rule can fail. No provider sees it.
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { renderPage } from '../../fixtures/site/src/render.ts';
import { siteOf, SITE_ORIGIN, type ProbePage } from './pages.ts';

type Node = Tree.ChildNode;
const isElement = (n: Node): n is Tree.Element => 'tagName' in n;
const textOf = (n: Node): string => (n.nodeName === '#text' ? (n as Tree.TextNode).value : 'childNodes' in n ? n.childNodes.map(textOf).join('') : '');

function toMarkdown(nodes: readonly Node[]): string {
  return nodes.map((n): string => {
    if (n.nodeName === '#text') return (n as Tree.TextNode).value;
    if (!isElement(n)) return '';
    const inner = () => toMarkdown(n.childNodes);
    switch (n.tagName) {
      case 'head': case 'script': case 'style': case 'iframe': return '';
      case 'h1': return `\n\n# ${inner()}\n\n`;
      case 'h2': return `\n\n## ${inner()}\n\n`;
      case 'h3': return `\n\n### ${inner()}\n\n`;
      case 'a': return `[${inner()}](${new URL(n.attrs.find(a => a.name === 'href')?.value ?? '', SITE_ORIGIN).href})`;
      case 'strong': return `**${inner()}**`;
      case 'pre': return `\n\n\`\`\`\n${textOf(n)}\n\`\`\`\n\n`;
      case 'ol': return `\n\n${n.childNodes.map((li, i) => `${i + 1}. ${textOf(li)}`).join('\n')}\n\n`;
      case 'ul': return `\n\n${n.childNodes.map(li => `* ${toMarkdown([li])}`).join('\n')}\n\n`;
      case 'table': {
        const rows = n.childNodes.filter(isElement).flatMap(b => b.childNodes).filter(isElement).map(tr => `| ${tr.childNodes.map(textOf).join(' | ')} |`);
        const columns = (rows[0]?.split('|').length ?? 2) - 2;
        return `\n\n${rows[0]}\n|${' --- |'.repeat(columns)}\n${rows.slice(1).join('\n')}\n\n`;
      }
      case 'p': case 'div': case 'section': case 'nav': case 'aside': case 'header': case 'footer': case 'blockquote': return `\n\n${inner()}\n\n`;
      default: return inner();
    }
  }).join('').replace(/\n{3,}/g, '\n\n');
}
function find(nodes: readonly Node[], tag: string): Tree.Element | null {
  for (const n of nodes) {
    if (!isElement(n)) continue;
    if (n.tagName === tag) return n;
    const inside = find(n.childNodes, tag);
    if (inside) return inside;
  }
  return null;
}
/** Drops what the cookie page's rule calls boilerplate: the notice and the directory inside the main element. */
const content = (n: Node): boolean => !isElement(n) || !['aside', 'nav'].includes(n.tagName);

export const sourceHtml = (page: ProbePage, version: number): string => {
  const [path, query] = page.path.split('?page=');
  return renderPage({ data: siteOf(page), root: `/r/${page.seed}`, path: path ?? '', page: Number(query ?? 1), version }).html;
};
export function sourceMarkdown(page: ProbePage, scope: 'main' | 'whole-page', version = 0): string {
  const nodes = parse(sourceHtml(page, version)).childNodes as Node[];
  if (scope === 'whole-page') return toMarkdown(nodes);
  return toMarkdown((find(nodes, 'main')?.childNodes ?? []).filter(content));
}

/** The page after its scripts and frames have loaded: `loaded` is what the site's content endpoint serves for this page. */
export function renderedMarkdown(page: ProbePage, loaded: string): string {
  const html = sourceHtml(page, 0);
  const target = /<section id="result"[^>]*><\/section>|<iframe [^>]*><\/iframe>/;
  if (!target.test(html)) throw new Error(`${page.id} has no place for loaded content`);
  return toMarkdown(parse(html.replace(target, `<section>${loaded}</section>`)).childNodes as Node[]);
}
