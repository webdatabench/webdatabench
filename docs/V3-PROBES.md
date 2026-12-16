# v3 provider probes: pages, requests and pass rules

Campaign 20261215a measures one provider, Spider, on five of the v3 provider tracks: speed, JavaScript rendering, output fidelity, freshness, and extraction on clean pages. Spider maintains this fork of the bench, so this file was committed before the first call to Spider. The commit order in git is the record of that.

OpenCore ran these tracks on other providers on 30 November and 2 December 2026. It published a summary per track in `site/src/data/provider-tracks/`. It did not publish its page list, its seeds, its request settings or its checking script. This run follows what was published and writes down every choice the published wording left open.

## Where the pages come from

Every page is on OpenCore's test site, `https://northstar-instruments.leoisadev.workers.dev/r/<seed>/`. Its source is in `fixtures/site`, and [FIXTURES.md](FIXTURES.md) describes it. The seed in the URL decides every price, version, code and date, so the answers come from the source and the seed. The seeds are new and each track has its own, so no URL here was requested before its first call.

The seeds are `wdb-20261215a-<track>-<n>`. The published counts are multiples of three, or of four for rendering, and the hard extraction notes speak of results "on every seed". This run therefore uses three seeds per track and four for rendering. Freshness uses one seed for each change and cache setting.

Every page family in the five published summaries has a page in the source. The counts match the published ones, and a test checks that they do.

| Track | Family | Pages | Path under the seed, for seed number s |
| --- | --- | --- | --- |
| speed | product | 9 | product pages `instrument-` s, 20+s, 40+s |
| speed | docs | 9 | docs articles `topic-` s, 20+s, 40+s |
| speed | blog | 6 | posts `field-notes-` s, 30+s |
| speed | pricing | 3 | `/pricing` |
| speed | category | 3 | `/store/category/<category s>?page=<s>` |
| rendering | js | 4 | `/resources/js` |
| rendering | lazy | 4 | `/resources/lazy` |
| rendering | iframe | 4 | `/resources/iframe` |
| rendering | shadow | 4 | `/resources/shadow` |
| fidelity | docs | 3 | docs article `topic-` 10+s |
| fidelity | product-table | 3 | product page `instrument-` 10+s |
| fidelity | pricing-table | 3 | `/pricing` |
| fidelity | links | 3 | docs section s, an index of ten articles |
| fidelity | boilerplate | 3 | `/resources/cookie` |
| fidelity | deep-page | 3 | `/resources/long`, a manual of 400 procedures |
| fidelity | accents | 3 | `/resources/nonEnglish`, in Spanish |
| freshness | revision | 12 | `/resources/freshness` |
| extraction | product | 3 | product page `instrument-` 30+s |
| extraction | units | 3 | product page `instrument-` 33+s |
| extraction | not-on-page | 3 | product page `instrument-` 36+s |
| extraction | pricing-list | 3 | `/pricing` |
| extraction | category-list | 3 | `/store/category/<category s+1>?page=1` |
| extraction | article | 3 | post `field-notes-` 10+s |
| extraction | docs | 3 | docs article `topic-` 30+s |

`npm run probes -- pages` prints the exact URLs in the order they are called.

Two names are our reading. For links we use a docs section, because its content is a list of links. For units we use the clean specifications table, because the summary for the hard pages lists unit conversion as a family of its own.

Extraction on hard pages is not measured. Its pages are in no published source.

## How the calls are made

Each page gets one call. Calls run one after another and are never retried, and each has 60 seconds. An API error, a refusal, a timeout, a page error inside a successful response and a blank page all count as misses. The run stops if the reported cost passes $3.

Call time runs from sending the request to reading the last byte of the response. The median and p95 use nearest rank over the calls that returned a page, as in `src/expansion/telemetry.ts`. If no call returned a page, they cover every call. Cost is the cost the provider reports on each response.

If the API answers that the account's plan does not include the endpoint a track needs, the track stops after that call. The provider is then listed under `leftOut` with the reason and has no score. OpenCore treated products its accounts could not run the same way.

### Spider's requests

The settings come only from Spider's public docs, read on 15 December 2026: `https://spider.cloud/llms.txt`, `llms-full.txt`, `docs/api`, `api/scrape.md` and `openapi.yaml`. One setting per track serves every page in it.

| Track | Request | Why |
| --- | --- | --- |
| speed | `POST /scrape` with `return_format: "markdown"`, `request: "http"` | The docs call `http` the fastest mode and suggest it for pages that render on the server, such as docs. All 30 pages do. |
| rendering | `POST /scrape` with `return_format: "markdown"`, `request: "browser"` | The docs say to force `browser` when a page renders with JavaScript. |
| fidelity | `POST /scrape` with `return_format: "markdown"`, `filter_output_main_only: true` | This is the documented filter for navigation, sidebars and footers. The docs say it is already on for markdown. |
| freshness, default cache | `POST /scrape` with `return_format: "markdown"` | No cache setting is sent. |
| freshness, cache off | the same with `cache: false` | The docs say this always fetches fresh. |
| extraction | `POST /ai/scrape` with `prompt` and `extraction_schema` | The docs send described fields to this route. It needs an AI plan. |

For rendering we send no scroll and no extra wait. Spider documents both. We know that the js page waits 1.5 seconds and that the lazy page needs a scroll, so adding them would use knowledge of the test pages. A customer who knows the page could set them, and this run does not measure that.

For extraction every page gets the same prompt: "Fill in the fields of the schema from what this page says. Use null for a field the page does not state." The schemas are in `src/probes/pages.ts`. The answer is read from `metadata.extracted_data`, where the docs say it arrives.

## Pass rules

The published rule for each track is quoted first. Where it left a choice, we took the stricter reading. A page passes only if every check on it passes. Checks read the text a person would see. Link targets do not count as text, and a value inside a longer word or number does not count either. HTML entities are not decoded.

### Speed

"Share of fixture pages whose response came back right, checked by script."

- Product needs the name, price, stock, SKU and rating, and each of the three specifications next to its label.
- Docs needs the title, the tools version, the three install commands and the three migration steps.
- Blog needs the title, date, author and both tags.
- Pricing needs each of the three plans with its own price and device count beside it.
- Category needs each of the five products with its own price beside it.

Navigation and footer text does not fail a speed page.

### Rendering

"Share of JavaScript-rendered fixture pages whose rendered content came back, checked by script."

The reference code that the page loads by script or frame must be in the output. It is absent from the first HTML the server sends.

### Fidelity

"Share of fixture pages whose output kept the tables and links and left out the boilerplate, checked by script."

- Docs needs the title as a top-level heading, each install command as a fenced code block under its own platform heading, and the three steps as a numbered list.
- Product-table needs the three specification rows as a Markdown pipe table with no row or cell added, lost or moved.
- Pricing-table needs the header row and three plan rows, under the same rule.
- Links needs all ten article links with their exact text and full absolute URL. A relative URL is a miss.
- Boilerplate needs the dispatch reference, and the output must leave out the cookie notice, the support directory, the header and side navigation, and the footer. No link may remain, because the content has none.
- Deep-page needs all 400 procedure headings in order and the archive reference under procedure 370.
- Accents needs both Spanish sentences exactly, accents included.

Only the boilerplate family fails for leftover navigation. Published providers passed the other families while failing that one.

### Freshness

"Times the provider returned the page's new revision right after it changed, at its default cache setting", and the same "with the cache turned off". The pass rate is the "share of fixture pages answered right across the cache checks".

The page prints a revision equal to the number of ten-minute blocks since 1 January 1970 UTC. For each of three changes, and for each cache setting, the page is called once before the change and once after it. That makes the published 12 calls and 3 pairs per setting. The earlier calls start 150 seconds before the change. The later ones start 10 seconds after it. Each change and cache setting has its own seed, so the earlier call is the first request for that URL.

A call passes if it returns the revision that was current when the call started. A pair is fresh if the later call returns the new revision and stale if it returns an older one. It is "other" if the later call returns neither or the earlier call failed. If a call runs across the change, the whole ten-minute window is dropped, counted in `excludedWindows` and replaced, at most twice.

### Extraction

"Share of clean fixture pages whose schema fields came back right, checked by script."

Every field in the schema must be there with the right value and the right JSON type. Text must match exactly. A number sent as text is a miss. Lists must be complete and in page order. Extra fields are ignored.

- Product asks for name, price in dollars, whether it is in stock, SKU and rating.
- Units asks for weight in grams, accuracy in parts per million and voltage in volts, as numbers.
- Not-on-page asks for the product name and a fax number the page does not have. The fax number must be null.
- Pricing-list asks for each plan's name, price and device count.
- Category-list asks for the name and price of each of five products.
- Article asks for title, author, date and tags.
- Docs asks for title, tools version and the three install commands.

## What differs from OpenCore's run

- The seeds are new, and the choice of pages within each family is ours.
- The checking script is ours. OpenCore's was not published, so our rules may be stricter or looser than theirs on any family.
- The calls come from another computer and network, on another date. Call times are not a like for like comparison. The run records connection round trips to the provider's API beside them.
- OpenCore reports that its pages "passed the controls". We check the pages offline instead. A test builds the right answer for every page from the site's source and shows that it passes, and that damaged answers fail. We do not open the live site ourselves, so we cannot see a difference between it and the published source.
- One provider was run. The runner takes any provider that has an entry in `src/probes/providers.ts`.

OpenCore's v1 findings record that Spider refused this site's domain as unsafe in October 2026. If it still does, those calls are misses here and the report says so.

## Changes after the first call

Pages, requests and rules do not change after the first call. Any later run or rule change is labelled post hoc, and the first result stays in the repository.
