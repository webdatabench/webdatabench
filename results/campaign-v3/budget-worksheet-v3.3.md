# v3.3 affordability worksheet: Spider add-on

Measured at: 2026-12-15T16:30:00Z

This worksheet funds one provider, Spider, for a later add-on run on the frozen tasks of campaign 20261125, the tasks every posted v3 provider ran. Every other provider's posted row comes from campaign 20261125 (Browserbase from its rerun, campaign 20261125c) and from the v3.2 worksheet; this worksheet changes none of them and none is run again.

Spider's credits are not free or sponsored: the account pays list price. The add-on is held to a cap below the account balance, so the wallet ledger stops Spider before the cap is passed. The cap is set from the worst case, not from expected use. Raw values: [balances-20261215.json](balances-20261215.json).

## What the add-on needs

The same as a v3.2 core: raw mode plus 3 agent runs that replay the raw response, on the default lane and on Spider's recommended lane (`readability: true`, providers/v3-recommended/spider.json). Worst case per lane is 2 physical calls per task at the settings matrix bound of 200 credits ($0.02).

- Pilot (20 dev tasks): the planner reserves the pilot, the 10-task repair allowance and a 40-task minimum core on both lanes, (40 + 100) x 2 = 280 calls = 56,000 credits.
- Core (59 tasks): 59 x 2 x 2 = 236 calls = 47,200 credits ($4.72).

Expected use is about 1 call per task per lane, well under 200 credits each.

| Provider | Balance | 5% floor | Usable | Worst case per call | Source of the bound | Lanes | Calls needed (59 core, worst case) | Verdict |
|---|---:|---:|---:|---|---|---:|---:|---|
| Spider | paid account, capped for this add-on | n/a | 100,000 credits | 200 credits | settings matrix (v2.1 bound) | 2 | 236 x 200 = 47,200 credits | run (cap $10.00 at list price) |
