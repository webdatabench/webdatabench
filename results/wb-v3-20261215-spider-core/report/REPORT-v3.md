# scraping-bench v3: 20261215-spider

Scores on the default lane measure each provider's default extraction (US location and cache off where the API allows); the recommended lane adds each provider's own documented settings. Every interval is a pairwise, unadjusted 95% cluster bootstrap interval and is exploratory: gaps compare each provider with the observed leader, so leader selection and multiplicity bias apply. No ranking here is a confirmatory claim.

## Headline: raw output, no model

Raw mode is the harness calling each provider on the task's page URL itself, with no agent, and checking that the response contains all 3 live key values (src/raw's v3 rules). It is the scrape headline. Agent mode gives Claude Haiku 5.5 the provider as its only tool; its runs replay the raw call's response, so the agent rows measure the model's reading of the same output.

Raw mode scores the 45 of 45 eligible tasks whose live key raw page text can establish (the same tasks for every provider); a provider error or empty response on one of them is a miss.

The recommended-lane settings were chosen after earlier campaigns ran on tasks this core shares (48 with 20261109e, 51 with 20261125, 51 with 20261125c); String's executeJS, for one, was picked after two JS pages failed there. On those tasks the recommended lane is a post-hoc rerun, not a held-out comparison.

### Raw mode, default lane (settings matrix)

| Provider | Tier | All 3 fields in the response | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters |
|---|---|---|---|---|---|
| spider | top (exploratory) | 22/45 49% | 14 to 79 | 13 to 85 | leader |

### Raw mode, recommended lane (each provider's documented config)

| Provider | Tier | All 3 fields in the response | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters |
|---|---|---|---|---|---|
| spider | top (exploratory) | 9/45 20% | 0 to 46 | 0 to 48 | leader |

### Agent mode, default lane (settings matrix)

Score is the mean of the 3 agent runs per task; the spread columns are each run's own score. Both count a missing run as a failure, and only a provider with every run on every eligible task is ranked.

| Provider | Tier | All 3 fields right, mean of runs | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters |
|---|---|---|---|---|---|
| spider | top (exploratory) | 23/45 51% | 17 to 81 | 17 to 86 | leader |

| Provider | Runs | Each run | Lowest to highest | SD |
|---|---|---|---|---|
| spider | 3 | 51%, 51%, 51% | 51% to 51% | 0.0 points |

### Agent mode, recommended lane (each provider's documented config)

Score is the mean of the 3 agent runs per task; the spread columns are each run's own score. Both count a missing run as a failure, and only a provider with every run on every eligible task is ranked.

| Provider | Tier | All 3 fields right, mean of runs | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters |
|---|---|---|---|---|---|
| spider | top (exploratory) | 10/45 22% | 0 to 49 | 0 to 49 | leader |

| Provider | Runs | Each run | Lowest to highest | SD |
|---|---|---|---|---|
| spider | 3 | 22%, 22%, 22% | 22% to 22% | 0.0 points |

## Speed, reliability and cost

Latency and errors are the raw call's, over the eligible tasks. Raw spend is the raw calls on the eligible tasks, divided by raw solves. Run spend is every physical provider call in the eligible tasks' final windows (the raw call, agent calls to an allowed redirect target, and any unfinished call at the reservation it keeps); spend in excluded windows is left out. It is divided by agent solves (mean of runs). Unknown means the rows carry no spend record. Model cost is not included (the model runs on a subscription pool).

| Provider | Lane | Raw status | Agent status | p50 latency | p95 latency | Error rate | Raw solved | Agent solved (mean) | Raw spend | Cost per raw solve | Run spend | Cost per agent solve |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| spider | default | complete | complete | 1.1 s | 2.6 s | 0% (0/45) | 22/45 49% | 51% | $0.016 | $0.0007 | $0.016 | $0.0007 |
| spider | recommended | complete | complete | 1.2 s | 2.1 s | 0% (0/45) | 9/45 20% | 22% | $0.016 | $0.0018 | $0.019 | $0.0019 |

## Answer-key drift since the freeze

Keys are fetched from each source's official API in every task window, so drift never fails a provider. 13 fields on 11 tasks of the 49 compared had moved since screening.

| Task | Field | Frozen key | Live key on run day |
|---|---|---|---|
| appstore/1375031369 | version | 5.56.0 | 5.58.2 |
| appstore/6830004679 | version | 26.45.1 | 26.49.0 |
| appstore/6830004679 | seller | seokyong kim | Trappist |
| appstore/650684932 | version | 7.4.0 | 7.6.0 |
| appstore/333903271 | version | 12.42 | 12.52 |
| steam/5472780 | developer | Vaelmino Games | Ladle Lantern |
| steam/5472780 | publisher | Vaelmino Games | Ladle Lantern |
| github/team-spotube/spotube | release | v6.0.0-beta.0 | v6.2.0 |
| github/huginn/huginn | release | v2026.11.09 | v2026.11.30 |
| github/ocrmypdf/OCRmyPDF | release | v17.14.0 | v17.15.1 |
| github/chartjs/Chart.js | release | v4.6.1 | v4.6.3 |
| crates/nix | version | 0.31.3 | 0.32.0 |
| npm/typescript-eslint | version | 8.72.1 | 8.76.0 |


## Gates

| Gate | Result | Detail |
|---|---|---|
| Eligible share of the frozen core at least 85% | PASS | 45/51 (88%) |
| No-tool control at most 10% | PASS | 0/51 0% on the tasks with a valid result from both controls; 52 valid of 59 admitted; tasks without both valid results leave the core |
| Correct-page control at least 95% | PASS | 49/51 96% on the tasks with a valid result from both controls; 55 valid of 59 admitted; tasks without both valid results leave the core |

## Headline: all 3 fields right

45 eligible core tasks from 14 operator clusters and 8 platform clusters. Operator clusters treat each Shopify store and each Mastodon server as its own cluster; platform clusters put every Shopify store in one cluster and every Mastodon server in one cluster. Tiers and gaps are exploratory.

Answer in response: tasks where the provider's initial response to the task's page URL contains all 3 key values (the raw check, no model), over the tasks whose response can establish every field. Agents can also fetch an allowed redirect target, so this is initial-response evidence, not a bound on what the agent read; it is a diagnostic, not a score.

| Provider | Tier | All 3 fields | Answer in response | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters | Gap to leader, platform clusters |
|---|---|---|---|---|---|---|---|
| spider | top (exploratory) | 23/45 51% | 22/45 49% | 17 to 81 | 17 to 86 | leader | leader |

## Per-field accuracy

Share of the 3 fields right per task, over the eligible core; by-kind columns are descriptive.

| Provider | Fields right | Fields in response | 95% interval, operator clusters | 95% interval, platform clusters | text | identifier | date | text-set | Stale-content failures |
|---|---|---|---|---|---|---|---|---|---|
| spider | 67% | 94/135 70% | 42 to 89 | 43 to 91 | 149/222 67% | 105/147 71% | 18/36 50% | n/a | 0 |

## Difficulty labels

After exclusions, with label-drift tasks left out. A label gets intervals and a ranking only if it has at least 10 tasks from at least 6 operator clusters and 3 platform stacks, with no operator above 30% of its tasks. Spread is the highest minus the lowest score over the identical provider set. Comparisons across labels are descriptive and confounded by source, even when every label passes.

| Label | Tasks | Operator clusters | Platform stacks | Largest operator | Label-drift left out | Rule |
|---|---|---|---|---|---|---|
| static | 25 | 5 | 5 | huggingface:huggingface 24% | 0 | counts only |
| js | 20 | 10 | 4 | github:github 30% | 0 | passes |
| protected | 0 | 0 | 0 | n/a | 0 | counts only |

### static, counts only

Fails the per-label rule, so scores are descriptive, with no intervals or ranking, and its difference from other labels is confounded by source.

Providers are listed alphabetically, not ranked.

| Provider | Score |
|---|---|
| spider | 22/25 88% |

Spread: n/a points, descriptive only.

### js

| Provider | Tier | Score | 95% interval, operator clusters | 95% interval, platform clusters | Gap to label leader, operator clusters | Gap to label leader, platform clusters |
|---|---|---|---|---|---|---|
| spider | top (exploratory) | 1/20 5% | 0 to 20 | 0 to 12 | leader | leader |

Spread: n/a points (operator clusters n/a; platform clusters n/a), exploratory.

### protected, counts only

No eligible tasks.

## Exclusions

Every excluded task stays in the rows. Window exclusions are symmetric (every provider loses the task) and count against the 85% gate. Label-drift tasks stay in the headline but leave label inference. Stale-content attempts are provider failures, not exclusions.

| Category | Tasks | By source | By label |
|---|---|---|---|
| unstable | 2 | hn 1, npm 1 | protected 1, static 1 |
| page-lag | 1 | mastodon 1 | js 1 |
| reference-unavailable | 1 | npm 1 | protected 1 |
| oracle-unavailable | 2 | mastodon 1, shopify 1 | js 2 |
| window-interrupted | 0 | none | none |
| label-drift (kept in headline) | 0 | none | none |
| stale-content (attempts, counted as failures) | 0 | none | none |

Stale-content attempts by provider: none.

## Controls

Each control has its own task windows. Admitted counts every task in the control round that decided. Scores are on the control's own valid windows, on the tasks with a valid result from both controls (what the gates use), and on the final provider-eligible subset.

| Control | Admitted | Valid | Excluded | Missing | Score on valid | Score on both valid | Gate (both valid) | Score on eligible subset |
|---|---|---|---|---|---|---|---|---|
| no-tool | 59 | 52 | oracle-unavailable 3, reference-unavailable 2, unstable 2 | 0 | 0/52 0% | 0/51 0% | <= 10%: met | 0/45 0% |
| correct-page | 59 | 55 | oracle-unavailable 3, reference-unavailable 1 | 0 | 53/55 96% | 49/51 96% | >= 95%: met | 43/45 96% |

Window exclusion categories: unstable, page-lag, reference-unavailable, oracle-unavailable, window-interrupted.

## Freeze replacements

Entities the freeze drew but could not use, each replaced by the next usable entity in its stratum by the same seed, and fields the gradability rule replaced.

No entity was replaced.

No field was replaced.
