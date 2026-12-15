# v2, re-measured, with Spider on search, map and crawl

The scrape, search, map and crawl tables below are the posted build (results/measure-v2-string) with one provider added on three tracks. Spider's search, map and crawl rows are a later run. Everything else comes from the stored v2 provider responses under docs/MEASURE-v2.md, and no other provider was called again. The gates named "Posted build" are the posted build's own.

## Build gates

| Gate | Result | Detail |
|---|---|---|
| Posted build: Correct-page control at least 97% on core scrape | PASS | 38/38 (2 pages without usable reference text) |
| Posted build: Every core scrape key is in its own correct-page text | PASS | 38 checked |
| Posted build: No provider or other non-proxy network attempt | PASS | 0 blocked, 73 model-proxy calls |
| Model endpoint: model-alone controls match the posted controls | PASS | search 6/30 against 5/30; map 0/15 against 0/15; crawl 0/12 against 0/12 |
| The posted rows alone reproduce the posted search, map and crawl tables | PASS | 2655 posted rows |
| No other provider's score, interval, cost or time changed | PASS | 1 tier or leader changes |
| No provider or other non-model network attempt | PASS | 0 blocked, 0 model calls |

Reference pages: 294 usable, 4 changed since the run, 0 unavailable.

## scrape

40 core tasks from 37 sites. Agent = Haiku finished the task reading the full responses. Retrieval = the answer was in what the provider returned to the agent: every successful response in the task, after dropping repeats.

| Provider | Tier | Agent | Retrieval | Gap to leader | Cost / finished task | Median time |
|---|---|---|---|---|---|---|
| contextdev | top | 38/40 95% (85–100) | 38/40 95% (85–100) | leader | 1.36¢ | 4.6 s |
| spider | top | 37/40 93% (81–100) | 38/40 95% (85–100) | -2 (-8–0) | 0.88¢ | 5.7 s |
| scrapfly | top | 36/40 90% (79–100) | 36/40 90% (79–100) | -5 (-12–0) | 1.17¢ | 6.0 s |
| string | top | 35/40 88% (76–97) | 38/40 95% (85–100) | -7 (-16–0) | 1.33¢ | 3.9 s |
| linkup | below | 34/40 85% (71–96) | 37/40 93% (81–100) | -10 (-21–-2) resolved | 1.23¢ | 4.0 s |
| firecrawl | below | 32/40 80% (66–92) | 36/40 90% (78–100) | -15 (-27–-5) resolved | 1.67¢ | 4.8 s |
| tinyfish | below | 31/40 78% (61–92) | 31/40 78% (61–92) | -17 (-33–-5) resolved | 0.71¢ | 4.6 s |
| browserbase | below | 30/40 75% (60–89) | 30/40 75% (60–89) | -20 (-34–-8) resolved | 1.93¢ | 3.6 s |
| you | below | 29/40 73% (56–89) | 31/40 78% (61–95) | -22 (-38–-8) resolved | 1.00¢ | 3.6 s |
| jina | below | 6/40 15% (5–26) | 18/40 45% (31–61) | -80 (-92–-67) resolved | 4.26¢ | 5.4 s |

Controls: model alone 0/40 0% (0–0); correct page given 38/38 100% (100–100).

| Provider | Page coverage | Median response | Median noise ratio | Answer past 12 KB |
|---|---|---|---|---|
| firecrawl | 98% (95–100) over 34 pages | 9.3 KB | 1.5× | 0 |
| contextdev | 99% (96–100) over 34 pages | 14.8 KB | 2.6× | 2 |
| tinyfish | 92% (83–99) over 34 pages | 5.8 KB | 1.1× | 0 |
| spider | 99% (98–100) over 34 pages | 6.8 KB | 1.4× | 0 |
| linkup | 100% (99–100) over 34 pages | 11.5 KB | 2.1× | 2 |
| scrapfly | 93% (85–100) over 34 pages | 14.4 KB | 2.6× | 0 |
| browserbase | 82% (68–94) over 34 pages | 13.5 KB | 2.5× | 2 |
| you | 85% (75–93) over 34 pages | 6.6 KB | 1.1× | 0 |
| jina | 73% (58–86) over 34 pages | 5.1 KB | 1.2× | 0 |
| string | 98% (95–100) over 34 pages | 14.3 KB | 2.4× | 1 |

| Provider | Parse failures | Old strict parser failures | Reading limit hits | Pages read | Arg mismatches | Agent pass, retrieval fail |
|---|---|---|---|---|---|---|
| firecrawl | 0 | 2 | 0 | 41 | 1 | none |
| contextdev | 0 | 2 | 0 | 41 | 1 | none |
| tinyfish | 0 | 1 | 0 | 40 | 1 | none |
| spider | 0 | 0 | 0 | 42 | 1 | none |
| linkup | 0 | 0 | 0 | 40 | 1 | none |
| scrapfly | 0 | 1 | 0 | 42 | 1 | none |
| browserbase | 0 | 1 | 0 | 47 | 1 | none |
| you | 0 | 0 | 0 | 41 | 1 | none |
| jina | 0 | 7 | 0 | 49 | 1 | none |
| string | 0 | 0 | 0 | 43 | 1 | none |

Full sets, descriptive only:

| Provider | Tasks | Retrieval | Page coverage |
|---|---|---|---|
| contextdev | 298 | 294/298 99% (96–100) | 99% |
| linkup | 298 | 284/298 95% (91–99) | 99% |
| you | 298 | 258/298 87% (76–95) | 90% |

## search

30 core tasks from 18 sites. Agent = Haiku finished the task reading the full responses. Retrieval = the answer was in what the provider returned to the agent: every successful response in the task, after dropping repeats.

| Provider | Tier | Agent | Retrieval | Gap to leader | Cost / finished task | Median time |
|---|---|---|---|---|---|---|
| linkup | top | 28/30 93% (85–100) | 23/27 85% (68–100) | leader | 2.19¢ | 6.2 s |
| firecrawl | top | 26/30 87% (71–97) | 22/27 81% (65–100) | -7 (-23–6) | 2.91¢ | 6.9 s |
| tinyfish | top | 26/30 87% (70–100) | 25/27 93% (84–100) | -7 (-21–6) | 0.97¢ | 8.2 s |
| contextdev | top | 25/30 83% (63–100) | 23/27 85% (68–100) | -10 (-27–4) | 1.39¢ | 8.4 s |
| string | below | 23/30 77% (56–96) | 19/27 70% (51–92) | -17 (-31–-4) resolved | 1.32¢ | 6.8 s |
| browserbase | below | 21/30 70% (50–87) | 11/27 41% (23–67) | -23 (-43–-6) resolved | 2.79¢ | 15.4 s |
| you | below | 21/30 70% (50–87) | 16/27 59% (36–84) | -23 (-46–-6) resolved | 2.64¢ | 4.8 s |
| spider | below | 16/30 53% (31–77) | 14/27 52% (30–77) | -40 (-60–-19) resolved | 7.23¢ | 16.7 s |

Controls: model alone 5/30 17% (0–38).

| Provider | Parse failures | Old strict parser failures | Reading limit hits | Pages read | Arg mismatches | Agent pass, retrieval fail |
|---|---|---|---|---|---|---|
| firecrawl | 0 | 0 | 0 | 46 | 26 | search-fresh-neovim-neovim, search-revenue-0000078003, search-revenue-0000051143, search-crates-rusqlite |
| contextdev | 0 | 2 | 0 | 48 | 26 | search-crates-rusqlite |
| tinyfish | 0 | 1 | 0 | 51 | 30 | search-crates-rusqlite |
| linkup | 0 | 0 | 0 | 38 | 21 | search-fresh-oven-sh-bun, search-crates-rayon, search-crates-rusqlite |
| browserbase | 0 | 4 | 0 | 64 | 44 | search-founding-Q9396, search-pypi-pydantic, search-crates-bytes, search-pypi-typer, search-fresh-oven-sh-bun, search-go-go-uber-org-zap, search-crates-rayon, search-pypi-attrs, search-crates-rusqlite |
| you | 0 | 1 | 0 | 42 | 28 | search-revenue-0001341439, search-fresh-neovim-neovim, search-revenue-0000078003, search-pypi-typer, search-crates-rayon, search-crates-rusqlite |
| string | 0 | 2 | 0 | 45 | 23 | search-crates-bytes, search-revenue-0000078003 |
| spider | 0 | 0 | 0 | 46 | 24 | search-pypi-attrs |

Full sets, descriptive only:

| Provider | Tasks | Retrieval | Page coverage |
|---|---|---|---|
| contextdev | 298 | 235/277 85% (78–91) | n/a |
| tinyfish | 298 | 225/277 81% (75–88) | n/a |
| linkup | 298 | 248/277 90% (83–95) | n/a |
| you | 298 | 216/277 78% (70–86) | n/a |

## map

15 core tasks from 15 sites. Agent = Haiku finished the task reading the full responses. Retrieval = the answer was in what the provider returned to the agent: every successful response in the task, after dropping repeats.

| Provider | Tier | Agent | Retrieval | Gap to leader | Cost / finished task | Median time |
|---|---|---|---|---|---|---|
| spider | top | 15/15 100% (100–100) | 15/15 100% (100–100) | leader | 1.15¢ | 10.1 s |
| string | top | 14/15 93% (80–100) | 14/15 93% (80–100) | -7 (-20–0) | 0.98¢ | 8.4 s |
| firecrawl | top | 13/15 87% (67–100) | 13/15 87% (67–100) | -13 (-33–0) | 1.32¢ | 11.3 s |
| contextdev | top | 12/15 80% (60–100) | 12/15 80% (60–100) | -20 (-40–0) | 0.98¢ | 6.4 s |

Controls: model alone 0/15 0% (0–0).

| Provider | Parse failures | Old strict parser failures | Reading limit hits | Pages read | Arg mismatches | Agent pass, retrieval fail |
|---|---|---|---|---|---|---|
| firecrawl | 0 | 0 | 0 | 19 | 0 | none |
| contextdev | 0 | 0 | 0 | 20 | 0 | none |
| string | 0 | 1 | 0 | 18 | 0 | none |
| spider | 0 | 0 | 0 | 15 | 0 | none |

Full sets, descriptive only:

| Provider | Tasks | Retrieval | Page coverage |
|---|---|---|---|
| contextdev | 60 | 43/60 72% (46–95) | n/a |
| string | 60 | 54/60 90% (73–100) | n/a |

## crawl

12 core tasks from 12 sites. Agent = Haiku finished the task reading the full responses. Retrieval = the answer was in what the provider returned to the agent: every successful response in the task, after dropping repeats.

| Provider | Tier | Agent | Retrieval | Gap to leader | Cost / finished task | Median time |
|---|---|---|---|---|---|---|
| firecrawl | top | 12/12 100% (100–100) | 12/12 100% (100–100) | 0 (0–0) | 8.29¢ | 27.1 s |
| scrapfly | top | 12/12 100% (100–100) | 12/12 100% (100–100) | leader | 3.49¢ | 15.2 s |
| spider | top | 12/12 100% (100–100) | 12/12 100% (100–100) | 0 (0–0) | 8.12¢ | 25.1 s |
| contextdev | top | 11/12 92% (75–100) | 11/12 92% (75–100) | -8 (-25–0) | 5.86¢ | 22.6 s |

Controls: model alone 0/12 0% (0–0).

| Provider | Expected pages | Returned with title | Returned, no title | Exact title | Page-specific part matches |
|---|---|---|---|---|---|
| firecrawl | 91 | 91 | 0 | 91 | 91 |
| contextdev | 91 | 90 | 0 | 42 | 90 |
| scrapfly | 91 | 91 | 0 | 91 | 91 |
| spider | 91 | 0 | 91 | 0 | 0 |

| Provider | Parse failures | Old strict parser failures | Reading limit hits | Pages read | Arg mismatches | Agent pass, retrieval fail |
|---|---|---|---|---|---|---|
| firecrawl | 0 | 1 | 0 | 16 | 0 | none |
| contextdev | 0 | 2 | 0 | 15 | 0 | none |
| scrapfly | 0 | 0 | 0 | 18 | 0 | none |
| spider | 0 | 0 | 1 | 36 | 0 | none |

Full sets, descriptive only:

| Provider | Tasks | Retrieval | Page coverage |
|---|---|---|---|
| contextdev | 40 | 36/40 90% (70–100) | n/a |

## Spider, a later run

Spider ran scrape only in the posted campaign, because its free wallet could not fund a bounded search, map or crawl call. Web Data Bench ran those three tracks on 2026-12-15, on the same frozen core tasks, with the same harness, agent prompt, limits and default lane. The adapter and its settings are the ones frozen on 2026-10-17. The keys are the ones frozen on 2026-10-19.

No other provider was called again. Every other row above is the posted row from results/measure-v2-string, and the build checks that none of their numbers moved. The leader changed on map, so gaps on that track are measured against the new leader.

### Model endpoint

The posted runs reached Claude Haiku 5.5 through an OpenAI-compatible proxy. This run reached it through the Claude Code CLI (scripts/model-shim.mjs, backend claude-cli). The CLI sends no temperature, and tool names reach the model with an `mcp__tools__` prefix. Before any Spider call, the model-alone control was run again on the same core tasks and compared with the posted control. For each track, the paired difference in the model-alone control (this run minus the posted one, on the same core tasks) has a 95% site-clustered bootstrap interval containing 0.

| Track | Posted control | This endpoint | Tasks that differ | Paired difference | 95% interval | Within |
|---|---|---|---|---|---|---|
| search | 5/30 | 6/30 | 1 | 3 | 0 to 10 | yes |
| map | 0/15 | 0/15 | 0 | 0 | 0 to 0 | yes |
| crawl | 0/12 | 0/12 | 0 | 0 | 0 to 0 | yes |

### Spider on search

Agent 16/30 (53%). Answer in response 14/27.

3 of Spider's 48 search calls failed. Each is counted as it came back:

- search-none-ky, call 1: empty 200: Provider returned blank content. `{"query":"ky npm version 9999.0.0 release integrity checksum","limit":10}`. The agent still finished the task.
- search-none-ky, call 2: empty 200: Provider returned blank content. `{"query":"npm ky@9999.0.0 integrity sha512","limit":10}`. The agent still finished the task.
- search-revenue-0000051143, call 2: empty 200: Provider returned blank content. `{"query":"International Business Machines 10-K annual report total revenue fiscal year ended December 31","limit":10}`. The agent missed the task.

Spider's search responses report no cost. When a response reports none, the harness keeps the reservation set before the call as its cost, for every provider. So the cost per finished task above, 7.23¢, counts 48 search calls at 0.02 USD each. Spider's request log charged 0.0450 USD for 48 of them (reconciliation.json). At that charge the cost per finished task would be 1.51¢. The table keeps the reservation figure, because that is the rule the posted rows were costed by.

| Task | Agent | Answer in response | Calls Spider answered | Agent answered | Key moved since the freeze |
|---|---|---|---|---|---|
| search-hex-phoenix | miss | yes | ok, 10 items<br>ok, 5 items | version: `1.8.19` | yes, and the answer matches the live key |
| search-pypi-pydantic | miss | no | ok, 10 items | version: `2.14.4`; installCommand: right | yes, and the answer matches the live key |
| search-revenue-0001341439 | miss | no | ok, 10 items<br>ok, 10 items<br>ok, 10 items | revenueUSD: no answer; fiscalYearEnd: right | could not be checked: fetch failed |
| search-fresh-neovim-neovim | miss | no | ok, 10 items<br>ok, 10 items | tag: `v0.13.0`; publishedDate: `2026-12-09` | yes, and the answer matches the live key |
| search-pub-http | miss | no | ok, 10 items<br>ok, 10 items<br>ok, 10 items | version: no answer | yes, and the answer does not match the live key |
| search-crates-bytes | miss | no | ok, 10 items | version: `1.12.2`; installCommand: right | yes, and the answer matches the live key |
| search-revenue-0000078003 | miss | yes | ok, 10 items<br>ok, 5 items | revenueUSD: no answer; fiscalYearEnd: right | could not be checked: fetch failed |
| search-fresh-vitejs-vite | miss | no | ok, 10 items<br>ok, 5 items | tag: `v8.4.4`; publishedDate: `2026-12-15` | yes, and the answer matches the live key |
| search-homebrew-git | miss | no | ok, 10 items<br>ok, 9 items<br>ok, 5 items | version: no answer | yes, and the answer does not match the live key |
| search-pypi-typer | miss | no | ok, 5 items | version: `0.29.3`; installCommand: right | yes, and the answer matches the live key |
| search-revenue-0000051143 | miss | no | ok, 10 items<br>empty 200: Provider returned blank content<br>ok, 10 items | revenueUSD: no answer; fiscalYearEnd: right | could not be checked: fetch failed |
| search-fresh-oven-sh-bun | miss | no | ok, 10 items | tag: `bun-v1.4.5`; publishedDate: `2026-11-19` | yes, and the answer matches the live key |
| search-rubygems-sinatra | miss | no | ok, 10 items | version: `4.2.2` | yes, and the answer matches the live key |
| search-pypi-attrs | pass | no | ok, 10 items<br>ok, 10 items | version: right; installCommand: right | no |
| search-crates-rusqlite | miss | no | ok, 10 items | version: `0.44.0`; installCommand: right | yes, and the answer matches the live key |

### Spider on map

Agent 15/15 (100%). Answer in response 15/15.

None of Spider's 16 map calls failed.

No task was missed.

### Spider on crawl

Agent 12/12 (100%). Answer in response 12/12.

None of Spider's 12 crawl calls failed.

Spider returned a native page title on 0 of 91 expected pages. The frozen adapter forwards none, so the agent had no title line to copy and the `records` field failed on every task. Titles do not decide the crawl score, but this is a real gap beside Firecrawl and Scrapfly, which returned all 91.

No task was missed.

### Keys that moved

Keys froze on 2026-10-19 and Spider ran 2026-12-15. drift.json resolves the key of every task Spider missed again from its live source, checked 2026-12-15: 15 checked, 11 moved, 3 could not be checked. The frozen-key scores above are the headline. Against the live keys, 9 of Spider's 14 missed agent tasks would pass: search 9, map 0, crawl 0.

### Spend

Spider's request log holds a row for 89 of the 90 calls these runs made, and charged 0.1055 USD for them. The responses themselves reported 0.0510 USD; search responses report no cost, and the log shows 0.0540 USD for those calls. The account balance fell by 0.1338 USD between the first and last reading of each run. Another Web Data Bench run drew on the same account at the same time, so the balance is an upper bound. The key drift check went through the forward proxy on the same account and cost at most 0.0009 USD. reconciliation.json has each run.

