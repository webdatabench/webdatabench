# scraping-bench v3: 20261215-spider

Scores on the default lane measure each provider's default extraction (US location and cache off where the API allows); the recommended lane adds each provider's own documented settings. Every interval is a pairwise, unadjusted 95% cluster bootstrap interval and is exploratory: gaps compare each provider with the observed leader, so leader selection and multiplicity bias apply. No ranking here is a confirmatory claim.

## Headline: raw output, no model

Raw mode is the harness calling each provider on the task's page URL itself, with no agent, and checking that the response contains all 3 live key values (src/raw's v3 rules). It is the scrape headline. Agent mode gives Claude Haiku 5.5 the provider as its only tool; its runs replay the raw call's response, so the agent rows measure the model's reading of the same output.

Raw mode scores the 18 of 18 eligible tasks whose live key raw page text can establish (the same tasks for every provider); a provider error or empty response on one of them is a miss.

### Raw mode, default lane (settings matrix)

| Provider | Tier | All 3 fields in the response | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters |
|---|---|---|---|---|---|
| spider | top (exploratory) | 10/18 56% | 24 to 84 | 22 to 89 | leader |

### Raw mode, recommended lane (each provider's documented config)

| Provider | Tier | All 3 fields in the response | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters |
|---|---|---|---|---|---|
| spider | top (exploratory) | 4/18 22% | 0 to 53 | 0 to 56 | leader |

### Agent mode, default lane (settings matrix)

Score is the mean of the 3 agent runs per task; the spread columns are each run's own score. Both count a missing run as a failure, and only a provider with every run on every eligible task is ranked.

| Provider | Tier | All 3 fields right, mean of runs | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters |
|---|---|---|---|---|---|
| spider | top (exploratory) | 10/18 56% | 24 to 84 | 22 to 89 | leader |

| Provider | Runs | Each run | Lowest to highest | SD |
|---|---|---|---|---|
| spider | 3 | 56%, 56%, 56% | 56% to 56% | 0.0 points |

### Agent mode, recommended lane (each provider's documented config)

Score is the mean of the 3 agent runs per task; the spread columns are each run's own score. Both count a missing run as a failure, and only a provider with every run on every eligible task is ranked.

| Provider | Tier | All 3 fields right, mean of runs | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters |
|---|---|---|---|---|---|
| spider | top (exploratory) | 4/18 22% | 0 to 53 | 0 to 56 | leader |

| Provider | Runs | Each run | Lowest to highest | SD |
|---|---|---|---|---|
| spider | 3 | 22%, 22%, 22% | 22% to 22% | 0.0 points |

## Speed, reliability and cost

Latency and errors are the raw call's, over the eligible tasks. Raw spend is the raw calls on the eligible tasks, divided by raw solves. Run spend is every physical provider call in the eligible tasks' final windows (the raw call, agent calls to an allowed redirect target, and any unfinished call at the reservation it keeps); spend in excluded windows is left out. It is divided by agent solves (mean of runs). Unknown means the rows carry no spend record. Model cost is not included (the model runs on a subscription pool).

| Provider | Lane | Raw status | Agent status | p50 latency | p95 latency | Error rate | Raw solved | Agent solved (mean) | Raw spend | Cost per raw solve | Run spend | Cost per agent solve |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| spider | default | complete | complete | 1.3 s | 4.9 s | 0% (0/18) | 10/18 56% | 56% | $0.022 | $0.0022 | $0.022 | $0.0022 |
| spider | recommended | complete | complete | 1.3 s | 3.0 s | 0% (0/18) | 4/18 22% | 22% | $0.0051 | $0.0013 | $0.0051 | $0.0013 |

## Answer-key drift since the freeze

Keys are fetched from each source's official API in every task window, so drift never fails a provider. 4 fields on 4 tasks of the 18 compared had moved since screening.

| Task | Field | Frozen key | Live key on run day |
|---|---|---|---|
| appstore/288419283 | version | 5.7.3 | 5.8 |
| appstore/6756442328 | version | 454.0 | 458.0 |
| crates/rustls-pki-types | version | 1.15.1 | 1.16.0 |
| npm/@babel/parser | version | 8.1.0 | 8.1.8 |


## Gates

| Gate | Result | Detail |
|---|---|---|
| Eligible share of the frozen core at least 85% | PASS | 18/20 (90%) |
| No-tool control at most 10% | FAIL | 0/0 n/a on the tasks with a valid result from both controls; 0 valid of 0 admitted |
| Correct-page control at least 95% | FAIL | 0/0 n/a on the tasks with a valid result from both controls; 0 valid of 0 admitted |

## Headline: all 3 fields right

18 eligible core tasks from 10 operator clusters and 9 platform clusters. Operator clusters treat each Shopify store and each Mastodon server as its own cluster; platform clusters put every Shopify store in one cluster and every Mastodon server in one cluster. Tiers and gaps are exploratory.

Answer in response: tasks where the provider's initial response to the task's page URL contains all 3 key values (the raw check, no model), over the tasks whose response can establish every field. Agents can also fetch an allowed redirect target, so this is initial-response evidence, not a bound on what the agent read; it is a diagnostic, not a score.

| Provider | Tier | All 3 fields | Answer in response | 95% interval, operator clusters | 95% interval, platform clusters | Gap to leader, operator clusters | Gap to leader, platform clusters |
|---|---|---|---|---|---|---|---|
| spider | top (exploratory) | 10/18 56% | 10/18 56% | 24 to 84 | 22 to 89 | leader | leader |

## Per-field accuracy

Share of the 3 fields right per task, over the eligible core; by-kind columns are descriptive.

| Provider | Fields right | Fields in response | 95% interval, operator clusters | 95% interval, platform clusters | text | identifier | date | text-set | Stale-content failures |
|---|---|---|---|---|---|---|---|---|---|
| spider | 71% | 38/54 70% | 46 to 93 | 47 to 93 | 64/87 74% | 45/63 71% | 6/12 50% | n/a | 0 |

## Difficulty labels

After exclusions, with label-drift tasks left out. A label gets intervals and a ranking only if it has at least 10 tasks from at least 6 operator clusters and 3 platform stacks, with no operator above 30% of its tasks. Spread is the highest minus the lowest score over the identical provider set. Comparisons across labels are descriptive and confounded by source, even when every label passes.

| Label | Tasks | Operator clusters | Platform stacks | Largest operator | Label-drift left out | Rule |
|---|---|---|---|---|---|---|
| static | 8 | 4 | 4 | appstore:apple 25% | 0 | counts only |
| js | 8 | 5 | 4 | bluesky:bluesky 25% | 0 | counts only |
| protected | 2 | 1 | 1 | npm:npm 100% | 0 | counts only |

### static, counts only

Fails the per-label rule, so scores are descriptive, with no intervals or ranking, and its difference from other labels is confounded by source.

Providers are listed alphabetically, not ranked.

| Provider | Score |
|---|---|
| spider | 8/8 100% |

Spread: n/a points, descriptive only.

### js, counts only

Fails the per-label rule, so scores are descriptive, with no intervals or ranking, and its difference from other labels is confounded by source.

Providers are listed alphabetically, not ranked.

| Provider | Score |
|---|---|
| spider | 0/8 0% |

Spread: n/a points, descriptive only.

### protected, counts only

Fails the per-label rule, so scores are descriptive, with no intervals or ranking, and its difference from other labels is confounded by source.

Providers are listed alphabetically, not ranked.

| Provider | Score |
|---|---|
| spider | 2/2 100% |

Spread: n/a points, descriptive only.

## Exclusions

Every excluded task stays in the rows. Window exclusions are symmetric (every provider loses the task) and count against the 85% gate. Label-drift tasks stay in the headline but leave label inference. Stale-content attempts are provider failures, not exclusions.

| Category | Tasks | By source | By label |
|---|---|---|---|
| unstable | 0 | none | none |
| page-lag | 0 | none | none |
| reference-unavailable | 0 | none | none |
| oracle-unavailable | 2 | shopify 2 | static 2 |
| window-interrupted | 0 | none | none |
| label-drift (kept in headline) | 0 | none | none |
| stale-content (attempts, counted as failures) | 0 | none | none |

Stale-content attempts by provider: none.

## Controls

Each control has its own task windows. Admitted counts every task in the control round that decided. Scores are on the control's own valid windows, on the tasks with a valid result from both controls (what the gates use), and on the final provider-eligible subset.

| Control | Admitted | Valid | Excluded | Missing | Score on valid | Score on both valid | Gate (both valid) | Score on eligible subset |
|---|---|---|---|---|---|---|---|---|
| no-tool | 0 | 0 | none | 0 | 0/0 n/a | 0/0 n/a | <= 10%: not met | 0/0 n/a |
| correct-page | 0 | 0 | none | 0 | 0/0 n/a | 0/0 n/a | >= 95%: not met | 0/0 n/a |

Window exclusion categories: unstable, page-lag, reference-unavailable, oracle-unavailable, window-interrupted.

## Freeze replacements

Entities the freeze drew but could not use, each replaced by the next usable entity in its stratum by the same seed, and fields the gradability rule replaced.

No entity was replaced.

No field was replaced.
