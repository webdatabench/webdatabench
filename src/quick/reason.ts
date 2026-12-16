// The machine reason a row carries for a miss. The vocabulary, in the order it is decided:
//
//   empty-body                        the call returned blank content
//   status-<n>                        the call failed with this HTTP status (the provider's own, or the page's it relayed)
//   error-<class>                     the call failed without a status: timeout, blocked, rate-limited, unsupported, other
//   key-absent:<fields>               the response does not hold these key values
//   wrong-field:<fields>              the value is in the response, but not in the part the check reads
//   url-recall:<got><<min>            a URL set came back with too few of the expected pages
//   url-precision:<got><<min>         a URL set came back with too many pages that were not expected
//
// Several can apply to one row, joined with `;` in that order.
import type { ExpectedField, Task, ToolData, ToolOutcome } from "../core/types.ts";
import { canonicalUrl, setScores } from "../grade/index.ts";
import { canonicalUrlsIn, containsValue, gradeRaw, type RawRules } from "../raw/index.ts";
import { inScope, isPageUrl } from "../../measure/retrieval.ts";

export function callReason(outcome: Extract<ToolOutcome, { kind: "error" }>): string {
  if (outcome.error === "empty") return "empty-body";
  if (outcome.status !== null) return `status-${outcome.status}`;
  return `error-${outcome.error}`;
}

type UrlField = Extract<ExpectedField, { kind: "url-set" }>;

/** The response's URLs and its text, apart: a value field is read in the text, a URL field in the URLs. */
function parts(data: ToolData): { readonly urls: readonly string[]; readonly text: string } {
  switch (data.track) {
    case "scrape":
      return { urls: data.finalUrl ? [data.finalUrl] : [], text: data.markdown };
    case "search":
      return { urls: data.hits.map((h) => h.url), text: data.hits.map((h) => `${h.title}\n${h.snippet}\n${h.content ?? ""}`).join("\n") };
    case "map":
      return { urls: data.urls, text: "" };
    case "crawl":
      return { urls: data.pages.map((p) => p.url), text: data.pages.map((p) => p.markdown).join("\n") };
    default: {
      const _exhaustive: never = data;
      return _exhaustive;
    }
  }
}

const fixed = (n: number) => n.toFixed(2);

/** Recall and precision of a returned URL set, filtered the way measure/retrieval.ts filters a map or crawl. */
function urlReasons(field: UrlField, input: Extract<Task["input"], { track: "map" | "crawl" }>, urls: readonly string[], text: string): string[] {
  const returned = [...new Set([input.site, ...urls.filter((u) => inScope(u, input.site) && isPageUrl(u))])];
  const got = returned.flatMap((u) => canonicalUrl(u) ?? []);
  const expected = field.urls.flatMap((u) => canonicalUrl(u) ?? []);
  const scores = setScores(got, expected);
  const out: string[] = [];
  if (scores.recall < field.minRecall) {
    out.push(`url-recall:${fixed(scores.recall)}<${fixed(field.minRecall)}`);
    // Every missing page is named in the text of a page that did come back: the provider saw it and did not return it.
    const named = canonicalUrlsIn(text);
    const missing = expected.filter((u) => !got.includes(u));
    if (missing.length > 0 && missing.every((u) => named.has(u))) out.push(`wrong-field:${field.name}`);
  }
  if (scores.precision < field.minPrecision) out.push(`url-precision:${fixed(scores.precision)}<${fixed(field.minPrecision)}`);
  return out;
}

/**
 * Why a response that came back does not hold the key. A value found only in the other part of the response (a
 * version in a hit's URL, a page URL in another page's text) is `wrong-field`.
 */
export function missReason({ expected, input, data, rules }: { expected: readonly ExpectedField[]; input: Task["input"] | null; data: ToolData; rules: RawRules }): string {
  const { urls, text } = parts(data);
  // A map or crawl is decided by its URL set alone, counted the way measure/retrieval.ts counts it.
  if (input !== null && (input.track === "map" || input.track === "crawl")) {
    const field = expected.find((f): f is UrlField => f.kind === "url-set");
    if (field) {
      const reasons = urlReasons(field, input, urls, text);
      return reasons.length ? reasons.join(";") : `key-absent:${field.name}`;
    }
  }
  const failed = gradeRaw(expected, data, rules).fields.filter((f) => !f.pass);
  const absent: string[] = [];
  const wrong: string[] = [];
  for (const verdict of failed) {
    const field = expected.find((f) => f.name === verdict.name);
    if (!field) continue;
    const elsewhere = field.kind === "url-set" ? field.urls.every((u) => canonicalUrlsIn(text).has(canonicalUrl(u) ?? "")) : containsValue(field, urls.join("\n"), rules) === true;
    (elsewhere ? wrong : absent).push(field.name);
  }
  const out = [...(absent.length ? [`key-absent:${absent.join(",")}`] : []), ...(wrong.length ? [`wrong-field:${wrong.join(",")}`] : [])];
  return out.length ? out.join(";") : "key-absent";
}
