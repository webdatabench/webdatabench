# v3.3 affordability worksheet: Spider add-on

Measured at: 2026-12-15T17:40:00Z

This worksheet funds one provider, Spider, for a later add-on run on the frozen tasks of campaign 20261125, the tasks every posted v3 provider ran. Every other provider's posted row comes from campaign 20261125 (Browserbase from its rerun, campaign 20261125c) and from the v3.2 worksheet. This worksheet changes none of them, and none is run again.

Spider is called with a standard account on list pricing, funded by the maintainers. Its credits are not free or sponsored. The add-on is held to a cap of 100,000 credits, set from the worst case and not from expected use, and the wallet ledger stops Spider before the cap is passed. The account held 40,000 credits when this was written, less than the cap plus its 5% floor, so no Spider call is made until the balance is at least 105,000 credits. Raw values: [balances-20261215.json](balances-20261215.json).

## What the add-on needs

The same as a v3.2 core: raw mode plus 3 agent runs that replay the raw response, on the default lane and on Spider's recommended lane (`readability: true`, providers/v3-recommended/spider.json). Worst case per lane is 2 physical calls per task at the settings matrix bound of 200 credits ($0.02).

- Pilot (20 dev tasks): the planner reserves the pilot, the 10-task repair allowance and a 40-task minimum core on both lanes, (40 + 100) x 2 = 280 calls = 56,000 credits.
- Core (59 tasks): 59 x 2 x 2 = 236 calls = 47,200 credits ($4.72).

Expected use is about 1 call per task per lane, well under 200 credits each.

| Provider | Balance | 5% floor | Usable | Worst case per call | Source of the bound | Lanes | Calls needed (59 core, worst case) | Verdict |
|---|---:|---:|---:|---|---|---:|---:|---|
| Spider | standard account; at least 105,000 credits before the first call | 5,000 | 100,000 credits | 200 credits | settings matrix (v2.1 bound) | 2 | 236 x 200 = 47,200 credits | run (cap $10.00 at list price) |
