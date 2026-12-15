# Spider on v2 scrape, run again

A later Spider run on the 40 v2 scrape core tasks, measured under docs/MEASURE-v2.md and added beside Spider's
posted scrape row. The base is `results/measure-v2-spider`.

- `spider` in the scrape table is OpenCore's run of 2026-10-19, `wb-v2-full-scrape-spider-v1`. It is unchanged.
- `spider-20261215` is the later run, `wb-v2-core-scrape-spider-v1`: the same frozen tasks and keys, the same
  harness, agent prompt, limits and default lane, and the adapter and settings frozen on 2026-10-17.
- `wb-v2-smoke-scrape-spider-v1` is a one-task check run first. It is kept because Spider billed it.
- `wb-v2-controls-scrape-none-cli-v1` is the model-alone control through this run's model endpoint. The
  correct-page control is replayed in the build. `fidelity.json` compares both with the posted controls.

The posted run costed each call by reading the wallet before and after it. This run shared its account with other
runs, so that meter was off and each call is costed at what its response reported.

`comparison.json` sets the two runs side by side for every task: what flipped, and whether the key moved or the
response changed. `drift.json` resolves again the key of every task the later run missed and of every task that
flipped. The frozen-key score in `summary.json` is the headline. `reconciliation.json` matches the spend to
Spider's request log. `site-addon/` is the folder the site reads.

Page coverage and noise for the later row use copies of the pages fetched on the day of the run. The copies the
posted rows used were fetched on 2026-10-20 and are not public.

Rebuild, with the stored responses, page copies and replay cache under `results/raw-private/`:

    node --experimental-strip-types scripts/v2-spider-scrape-measure.mjs --report
