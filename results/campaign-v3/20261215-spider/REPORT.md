# Spider on v3 scrape: add-on campaign 20261215-spider

Spider ran on 2026-12-15, three weeks after the posted v3 providers, on the same frozen tasks, agent, limits and grader. On its default lane Claude Haiku 5.5 got all 3 fields right on 23 of 45 eligible tasks (51%, 95% interval 17 to 81, operator clusters), and Spider's raw response carried all 3 key values on 22 of 45 (49%, 14 to 79). Counting the 14 tasks it has no score for as not run, that is 23 of 59 (39%) for the agent and 22 of 59 (37%) raw. Against the posted leader, Context.dev, on the 45 tasks both runs graded, Spider is 49 points lower (-83 to -19), so it sits below the top tier (exploratory). It answered most static pages and almost no pages that need JavaScript.

The machine-generated report, with every table, is [REPORT-v3.md](../../wb-v3-20261215-spider-core/report/REPORT-v3.md). Run files: `results/wb-v3-20261215-spider-core/` (calls.jsonl with response hashes only, results.jsonl, raw.jsonl, windows.jsonl, oracle.jsonl, manifest.json, v3-rows.json, report/summary-v3.json).

## How this run relates to the posted ones

- It is a later add-on run. Spider had no credit for a v3 core in November, so the worksheet then listed it as not run. This campaign was frozen from campaign 20261125 with `freeze --from 20261125 --inputs v3.3`, the way campaign 20261125c reran Browserbase. The tasks are byte for byte 20261125's provider-eligible core (59 tasks), and nothing was drawn.
- Every posted provider's numbers are unchanged. Spider's row is separate, dated 2026-12-15, and marked as a later run.
- Spider's default lane is its v3.2 settings matrix row, frozen 2026-11-25: markdown output, US location, cache off. Its recommended lane adds `readability: true`, the one setting Spider's API reference describes as improving content for LLM use. That lane was chosen from the docs before any Spider v3 call.
- Spider was called with a standard account on list pricing, funded by the maintainers.
- Same model, reached another way: Claude Haiku 5.5 with the harness's own system prompt and native tool calls, reached through the Claude Code CLI (`scripts/model-shim.mjs`) instead of the upstream OpenAI-compatible proxy. The CLI adds a one-line identity, a short environment block and the signed-in account's email to the prompt, and the tool names arrive as `mcp__tools__scrape` and `mcp__tools__read_more`. Every run manifest records `modelBackend: "claude-cli"`, and the core run publishes only because the fidelity gate below passed.
- The harness's own traffic went through a residential forward proxy. That covers answer-key fetches, robots.txt, the plain GET probe and every reference render. The posted runs fetched from their operator's machine.
- The two runs are on different days with live keys, so a gap between Spider and a posted provider mixes the providers with three weeks of page changes. It is not a controlled comparison.

## Why Spider's core is 45 tasks, not 59

Spider's core shrank in two steps, both from this run's own task windows:

1. The controls left out 8 of the 59 tasks, so Spider was dispatched on 51. Two Shopify stores rate-limited the oracle's key fetches through the proxy (429). npm's Cloudflare challenged three reference renders through the proxy. One Mastodon post was deleted (404). Two windows were unstable because a mid-window key fetch failed.
2. Spider's own windows excluded 6 more, leaving 45 eligible. Two oracle fetches never succeeded (one Shopify store, one Mastodon server). One Mastodon page did not match its key (page lag). One npm render was challenged. Two windows were unstable.

The posted providers ran on all 59 tasks with none excluded. Exclusions are symmetric inside a run: every lane and agent run of Spider lost the same tasks. The comparison with posted providers is paired on the tasks both runs graded, 45 here. With the 14 unscored tasks counted as failures, Spider scores 23 of 59 (39%), so the exclusions did not lift its score. The 85% gate passes on the core Spider was dispatched on (45 of 51, 88%), and 45 of 59 is 76% of the posted core.

## Scores

| Lane | Agent, all 3 fields (mean of 3 runs) | 95% interval, operator clusters | Raw, all 3 in the response | Counting unscored tasks as failures (agent / raw) |
|---|---|---|---|---|
| Default | 23/45, 51% | 17 to 81 | 22/45, 49% | 23/59 / 22/59 |
| Recommended (`readability: true`) | 10/45, 22% | 0 to 49 | 9/45, 20% | 10/59 / 9/59 |

The 3 agent runs agreed on every task in both lanes, with a spread of 0.0 points. By label, Spider got 22 of 25 static tasks and 1 of 20 JavaScript tasks.

Paired against each posted provider on the 45 shared tasks, agent mode, default lane. Spider minus the provider, with the 95% operator-clustered interval:

| Provider (posted 20261125) | Its score on the 45 | Spider minus it | Verdict, exploratory |
|---|---|---|---|
| Context.dev, leader | 100% | -49 (-83 to -19) | resolved |
| String | 82% | -31 (-64 to -7) | resolved |
| Firecrawl | 71% | -20 (-62 to 20) | unresolved difference |
| TinyFish | 42% | +9 (-31 to 46) | unresolved difference |
| Browserbase, rerun 20261125c | 40% | +11 (0 to 31) | unresolved difference |
| Linkup | 36% | +16 (0 to 43) | unresolved difference |

Raw mode gives the same order: Spider is 51 points under Context.dev (-86 to -21) and 24 under String (-51 to -7). The other gaps are unresolved.

## Speed, reliability and cost

| Lane | p50 latency | p95 latency | Errors | Spider spend on eligible tasks | Cost per finished task (agent) |
|---|---|---|---|---|---|
| Default | 1.1 s | 2.6 s | 0 of 45 | $0.016 | $0.0007 |
| Recommended | 1.2 s | 2.1 s | 0 of 45 | $0.019 | $0.0019 |

Spider returned no API error, refusal or empty response on any call. Every agent run answered, with no deadline, model or protocol stop.

## Per-task misses, default lane

Spider's markdown missed 23 of the 45 tasks. The agent missed 22 of them. On mastodon/opalstack.social it read the username anyway in all 3 runs.

| Tasks | Fields missing | Why |
|---|---|---|
| bluesky: 6 posts | display name, post text or date | the markdown is 260 to 290 characters, the app shell with no post |
| crates: hermit-abi, nix, rand_core, textwrap | version, description, license | about 240 characters, the app shell |
| mastodon: 7 posts (mastodon.la, mastodonapp.uk, nerdculture.de, nfld.me, opalstack.social, rail.chat, theblower.au) | username, post text or date | about 300 to 340 characters, the shell around the post |
| github: Chart.js, leveldb, huginn, OCRmyPDF, serviette, spotube | release tag | the page came back in full, 12,000 to 39,000 characters, without the latest-release block, which GitHub loads with JavaScript |

20 of the 23 misses are on pages labelled `js`. The other 3 are Bluesky posts labelled `static`, whose fields the screening browser saw without JavaScript but whose markdown here was still the bare shell. On these pages Spider's default `smart` mode returned the server's HTML and did not switch to a browser.

The recommended lane lost 13 tasks the default lane solved and gained none. Five App Store pages lost version, seller or genre. Six Hugging Face pages lost license or task. Two Steam pages lost developer, publisher and release date. Readability's boilerplate filter removed the blocks that hold those fields.

## Controls and the fidelity gate

| Control | This run, eligible core | This run, own valid results | Posted 20261125c | Posted 20261125, round 1 | Gate |
|---|---|---|---|---|---|
| No tool | 0 of 51 | 0 of 52 | 0 of 59 | 2 of 59 | at most 10%, passes |
| Correct page | 49 of 51, 96% | 53 of 55 | 58 of 59 | 58 of 59 | at least 95%, passes |

The fidelity gate pairs this run's controls with 20261125c's on the tasks both graded. No tool: difference 0 on 52 tasks (0 to 0). Correct page: -1.8 points on 55 tasks (-5.7 to 0). Both intervals contain 0 and both gates pass, so the gate passed. It is recorded in `fidelity.json` and in the core run's manifest.

The two correct-page misses:

- github/pathwaycom/serviette. Upstream missed it the same way in both posted rounds: license and language right, release tag null. It is 20261125c's one correct-page miss.
- github/team-spotube/spotube. Upstream answered it in both rounds. Here the model left the release tag null after trying to open the releases page, which the URL allowlist refused. The page now shows the release title "Spotube v6.2.0".

github/huginn/huginn missed the release tag in its first correct-page window. That window was excluded as unstable, and the rerun answered all three fields. Upstream answered huginn in both rounds.

## Pilot

The pilot ran on the 20 frozen dev tasks before the core, and nothing was changed after reading it. 18 tasks were eligible, and the two Shopify tasks had no key fetch through the proxy. On the default lane Spider's response carried all 3 key values on 10 of 18. The misses were on Mastodon, crates.io, GitHub and Bluesky pages, as in the core. The recommended lane carried them on 4 of 18. No call errored, and no lane, task or body was changed after the pilot. Its files are in `results/wb-v3-20261215-spider-pilot/`.

## Post hoc and set aside

- Nothing about Spider was chosen or rerun after seeing its results.
- Two control attempts made before the published one were set aside unpublished. One stopped when its headless browser was killed, and the other was stopped to rebase onto the current main branch. Neither called a provider.
- No Spider call was made before this campaign's freeze. The posted rows of every other provider are untouched.

## Spend

- Spider scrape calls, from the API's own `costs` fields: pilot 36 calls, 268 credits ($0.027). Core 99 calls, 692 credits ($0.069).
- Proxy bandwidth from the same account: about 17,100 credits ($1.71) for the controls and about 6,900 ($0.69) for the core.
- Model: no API spend. The agent ran on the operator's own Claude login through the CLI.
