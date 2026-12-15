# Spider on v2 search, map and crawl

Spider's later runs measured under docs/MEASURE-v2.md and added to the posted build, `results/measure-v2-string`.
Spider ran scrape only in the v2 campaign, because its free wallet could not fund a bounded search, map or crawl
call. These runs used a standard paid account on 2026-12-15, with the adapter and default lane frozen on 2026-10-17
and the keys frozen on 2026-10-19.

- Search: `wb-v2-core-search-spider-v1`, the 30 core tasks.
- Map: `wb-v2-core-map-spider-v1`, the 15 core tasks.
- Crawl: `wb-v2-core-crawl-spider-v1`, the 12 core tasks.
- `wb-v2-smoke-<track>-spider-v1` are one-task checks run first. They are kept because Spider billed them.
- `wb-v2-controls-<track>-none-cli-v1` are the model-alone control on the same core tasks through this run's model
  endpoint. `fidelity.json` compares them with the posted controls.

The stored responses of the other providers are not in this repository, so this build does not replay them.
`scripts/v2-spider-measure.mjs` measures Spider's rows with the same code, takes every other row from the posted
`rows.jsonl`, and aggregates them together with `measure/aggregate.ts`. It stops unless the posted rows alone
reproduce the posted tables and no other provider's number moved. Spider's scrape row is the posted one.

`drift.json` resolves again the key of every task Spider missed. The frozen-key scores in `summary.json` are the
headline. `reconciliation.json` matches the spend to Spider's request log. `site-addon/` is the folder the site reads.

Rebuild, with the stored responses and replay cache under `results/raw-private/`:

    node --experimental-strip-types scripts/v2-spider-fidelity.mjs
    node --experimental-strip-types scripts/v2-spider-measure.mjs --report
