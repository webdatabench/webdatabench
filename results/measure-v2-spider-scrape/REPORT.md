# v2, re-measured, with Spider run again on scrape

The tables below are the posted build with Spider's later runs added. Search, map and crawl are as in results/measure-v2-spider. The scrape table has one more row, `spider-20261215`, a later run of Spider beside its posted row. Everything else comes from the stored v2 provider responses under docs/MEASURE-v2.md, and no other provider was called again. The gates named "Posted build" are the posted build's own.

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
| Scrape, later run: model-alone and correct-page controls match the posted controls | PASS | model alone 0/40 against 0/40; correct page given 34/36 against 38/38 |
| Scrape, later run: the posted rows alone reproduce the posted scrape table | PASS | 1174 posted scrape rows |
| Scrape, later run: no posted row's score, interval, cost or time changed, Spider's posted row included | PASS | 0 tier or leader changes |
| Scrape, later run: no provider or other non-model network attempt | PASS | 0 blocked, 0 model calls |

Reference pages: 294 usable, 4 changed since the run, 0 unavailable.

## scrape

40 core tasks from 37 sites. Agent = Haiku finished the task reading the full responses. Retrieval = the answer was in what the provider returned to the agent: every successful response in the task, after dropping repeats.

| Provider | Tier | Agent | Retrieval | Gap to leader | Cost / finished task | Median time |
|---|---|---|---|---|---|---|
| contextdev | top | 38/40 95% (85–100) | 38/40 95% (85–100) | leader | 1.36¢ | 4.6 s |
| spider | top | 37/40 93% (81–100) | 38/40 95% (85–100) | -2 (-8–0) | 0.88¢ | 5.7 s |
| scrapfly | top | 36/40 90% (79–100) | 36/40 90% (79–100) | -5 (-12–0) | 1.17¢ | 6.0 s |
| string | top | 35/40 88% (76–97) | 38/40 95% (85–100) | -7 (-16–0) | 1.33¢ | 3.9 s |
| spider-20261215 | top | 35/40 88% (72–100) | 40/40 100% (100–100) | -7 (-26–10) | 0.97¢ | 6.7 s |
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
| spider-20261215 | 100% (100–100) over 34 pages | 6.6 KB | 1.3× | 3 |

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
| spider-20261215 | 0 | 0 | 0 | 40 | 1 | none |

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

## Spider on scrape, a later run

Spider's posted scrape row is OpenCore's run of 2026-10-19 (wb-v2-full-scrape-spider-v1): 37/40. It is the row `spider` in the scrape table above and it is unchanged. Web Data Bench ran Spider again on 2026-12-15 on the same 40 frozen core tasks, with the same harness, agent prompt, limits and default lane, the adapter and settings frozen on 2026-10-17 and the keys frozen on 2026-10-19. That run is the row `spider-20261215`: 35/40 (88%), answer in response 40/40, tier top, cost per finished task 0.97¢.

Both rows are in the table so the posted one can be read beside the new one. No other provider was called again, and the build checks that no posted row moved.

One setting differs from the posted run. In October Spider's account had no other user, and the harness read the wallet before and after each call to cost it. This run shared its account with other runs, so the meter was left off and each call is costed at what its response reported.

Page coverage and noise for the later row compare each response with a copy of the page fetched on the day of the run (289 pages usable, 38 of the 40 core pages). The posted rows used copies fetched on 2026-10-20.

### Model endpoint

The posted runs reached Claude Haiku 5.5 through an OpenAI-compatible proxy. This run reached it through the Claude Code CLI (scripts/model-shim.mjs, backend claude-cli). Both scrape controls were run through it before any Spider call. For each control, the paired difference (this run minus the posted one, on the same core tasks) has a 95% site-clustered bootstrap interval containing 0.

| Control | Posted | This endpoint | Tasks that differ | Paired difference | 95% interval | Within |
|---|---|---|---|---|---|---|
| model alone | 0/40 | 0/40 | 0 | 0 | 0 to 0 | yes |
| correct page given | 38/38 | 34/36 | 2 | -6 | -14 to 0 | yes |

The posted copies of the pages are not public, so the correct-page control here uses the pages as they are today. 4 of the 40 core pages are left out: fixture-v2-js-19019-2-scrape-js-rendered-field-102 (a test page that needs a browser; no copy of its rendered text here); fixture-v2-js-19019-3-scrape-js-rendered-field-102 (a test page that needs a browser; no copy of its rendered text here); scrape-pypi-click (the frozen key is no longer in the page); scrape-pypi-typer (the frozen key is no longer in the page). The posted control passed all 38 pages it graded and its per-page rows are not public, so each page graded here is paired with a posted pass. Failed here: scrape-pypi-pydantic-settings (the model answered version: `2.16.4`; the key has moved since the freeze, so the page given was right and the frozen key was not); scrape-page-https-docs-docker-com-get-started-docker-concepts-running-containers-sharing-local-files (the model answered heading: `Keep data with volumes and bind mounts`; the key has moved since the freeze, so the page given was right and the frozen key was not).

### Calls and misses

None of Spider's 41 scrape calls failed.

| Task | Agent | Answer in response | Agent answered | Key moved since the freeze |
|---|---|---|---|---|
| scrape-pypi-click | miss | yes | version: `8.5.1` | yes, and today's answer matches the live key |
| scrape-pypi-typer | miss | yes | version: `0.29.3` | could not be checked: Project page does not expose latest version 0.29.3 in its heading: https://pypi.org/project/typer/ |
| scrape-pypi-pydantic-settings | miss | yes | version: `2.16.4` | yes, and today's answer matches the live key |
| scrape-page-https-docs-firecrawl-dev-ai-onboarding-agent-auth | miss | yes | heading: no answer | no |
| scrape-page-https-docs-docker-com-get-started-docker-concepts-running-containers-sharing-local-files | miss | yes | heading: `Keep data with volumes and bind mounts` | yes, and today's answer matches the live key |

### 2026-10-19 against 2026-12-15, task by task

32 of the 40 tasks came out the same in both runs: 32 passed both times and 0 missed both times. 8 flipped: 3 from a miss to a pass and 5 from a pass to a miss. Spider's first response was byte for byte the same on 0 tasks. comparison.json has every task.

| Task | October | Today | Why | Key moved | Response size, October to today | Answered in October | Answered today |
|---|---|---|---|---|---|---|---|
| fixture-v2-js-19019-2-scrape-js-rendered-field-102 | miss | pass | Spider's output changed: the answer was in one response and not the other | no | 179 to 589 bytes | reference: no answer | reference: `Calibration-2114903172` |
| fixture-v2-js-19019-3-scrape-js-rendered-field-102 | miss | pass | Spider's output changed: the answer was in one response and not the other | no | 179 to 589 bytes | reference: no answer | reference: `Calibration-2584248189` |
| scrape-pypi-click | pass | miss | the key moved | yes, and today's answer matches the live key | 28210 to 37435 bytes | version: `8.5.0` | version: `8.5.1` |
| scrape-pypi-typer | pass | miss | Spider's output changed in size, and the agent read a different answer from it | could not be checked: Project page does not expose latest version 0.29.3 in its heading: https://pypi.org/project/typer/ | 46704 to 56009 bytes | version: `0.27.3` | version: `0.29.3` |
| scrape-pypi-pydantic-settings | pass | miss | the key moved | yes, and today's answer matches the live key | 31592 to 41394 bytes | version: `2.16.0` | version: `2.16.4` |
| scrape-page-https-docs-firecrawl-dev-ai-onboarding-agent-auth | pass | miss | Spider's output changed in size, and the agent read a different answer from it | no | 1964 to 1944 bytes | heading: `Agent Auth (WorkOS ID-JAG)` | heading: no answer |
| scrape-page-https-docs-docker-com-get-started-docker-concepts-running-containers-sharing-local-files | pass | miss | the key moved | yes, and today's answer matches the live key | 11416 to 19232 bytes | heading: `Sharing local files with containers` | heading: `Keep data with volumes and bind mounts` |
| scrape-page-https-docs-browserbase-com-account-enterprise-security | miss | pass | Spider's output changed in size, and the agent read a different answer from it | no | 4898 to 4846 bytes | heading: no answer | heading: `Enterprise security` |

### Keys that moved

Keys froze on 2026-10-19. drift.json resolves again, from its live source, the key of every task this run missed and of every task that flipped, checked 2026-12-15: 8 checked, 3 moved, 1 could not be checked. The frozen-key score is the headline. Against the live keys, 3 of the 5 tasks the later run missed would pass.

### Spend

Spider's request log holds a row for 42 of the 42 calls these runs made, and charged 0.0082 USD for them. The responses themselves reported 0.0082 USD. The account balance fell by 0.0635 USD between the first and last reading of each run. Other Web Data Bench runs draw on the same account, so the balance is an upper bound. The key drift check and the reference page copies went through the forward proxy on the same account and cost at most 0.0112 USD. reconciliation.json has each run.

