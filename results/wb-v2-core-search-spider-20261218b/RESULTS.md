# Benchmark results

Model costs are list-price estimates. Raw n/a tasks are excluded from success rates. Controls and fake adapters are not ranked against providers.

| Track | Provider | Lane | Mode | Tasks | Success | 95% CI | Median ms | P90 ms | USD/success |
|---|---|---|---|---:|---:|---|---:|---:|---:|
| search | spider | default | agent | 30 | 0.600 | 0.393–0.821 | 7214 | 13249 | 0.020847 |
| search | spider | default | raw | 27 | 0.519 | 0.296–0.742 | 1683 | 4929 | 0.007571 |

## Paired differences from the best in each cohort

| Track | Lane | Mode | Provider | Reference | Paired tasks | Difference | 95% CI | Interpretation |
|---|---|---|---|---|---:|---:|---|---|
| search | default | agent | spider | spider | 30 | 0.000 | 0.000–0.000 | unresolved |
| search | default | raw | spider | spider | 27 | 0.000 | 0.000–0.000 | unresolved |

Exploratory unadjusted 95% intervals. Multiple comparisons and selecting the best on these same data increase false-positive risk; unresolved is not a tie.

Per-family success and error-class counts are included in summary.json.
