# Spider on v3 scrape: add-on campaign 20261215-spider

Status on 2026-12-15: the controls ran and the fidelity gate passed. Spider's pilot and core have not run yet. The account that pays for Spider's calls holds 22,888 credits, and the frozen worksheet allows no Spider call until it holds 105,000. No Spider scrape call has been made, so this report has no Spider score.

## What this run is

Spider was not run in the posted v3 campaigns because it had no credit for a core then. This campaign adds it later, on the same frozen tasks. It is derived from campaign 20261125 with `freeze --from 20261125 --inputs v3.3`: the core is 20261125's provider-eligible core after its controls (59 tasks, `core-tasks-repair1.json`), the pilot is its pilot, and nothing is drawn. Campaign 20261125c reran Browserbase on the same tasks the same way. Every posted provider row stays as it is, byte for byte.

Spider runs under the v3.2 settings matrix row frozen on 2026-11-25 (US location, cache off), plus a recommended lane chosen from Spider's docs on 2026-12-15, before any Spider v3 call: `readability: true`, the one setting the API reference describes as improving content for LLM use. The worksheet is `budget-worksheet-v3.3.md`.

## Methodology changes from the posted runs

- Same model, reached another way. The agent is Claude Haiku 5.5 with the harness's system prompt, tools, limits and grader. The posted runs reached it through an OpenAI-compatible proxy. This run reaches it through the Claude Code CLI (`scripts/model-shim.mjs`), with the harness's system prompt in place of Claude Code's and native tool calls through a small MCP bridge. The CLI adds a one-line identity, a short environment block and the signed-in account's email to the prompt, and the tool names reach the model as `mcp__tools__scrape` and `mcp__tools__read_more`. Every run manifest records `modelBackend: "claude-cli"`.
- Spider is called with a standard account on list pricing, funded by the maintainers.
- The harness's own traffic goes through a residential forward proxy. That covers the answer-key APIs, robots.txt, the plain GET probe and every reference render. Nothing in this run dials a target page from the operator's machine. The posted runs fetched directly from their operator's machine.

## Controls and the fidelity gate

Both controls ran on the 59 frozen tasks from 17:42 to 20:33 UTC, each in its own task window, with the same oracle, render and exclusion rules as the posted runs.

| Control | This run, eligible core | This run, own valid results | Posted 20261125c | Posted 20261125, round 1 | Gate |
|---|---|---|---|---|---|
| No tool | 0 of 51 | 0 of 52 | 0 of 59 | 2 of 59 | at most 10%, passes |
| Correct page | 49 of 51, 96% | 53 of 55 | 58 of 59 | 58 of 59 | at least 95%, passes |

The fidelity gate compares this run's controls with 20261125c's, paired on the tasks both graded, with a 95% operator-clustered bootstrap interval. No tool: 52 paired tasks, difference 0, interval 0 to 0. Correct page: 55 paired tasks, difference -1.8 points, interval -5.7 to 0. Both intervals contain 0 and both gates pass, so the gate passes. The record is `fidelity.json`, and the core run copies it into its manifest.

The two correct-page misses on the eligible core:

- github/pathwaycom/serviette. Upstream missed it too, in both posted rounds, the same way: license and language right, release tag null. It is 20261125c's one correct-page miss.
- github/team-spotube/spotube. Upstream answered it in both posted rounds. Here the model returned the license and language and left the release tag null after trying to open the releases page, which the URL allowlist refused. The page now labels the latest release "Spotube v6.2.0", the release title, and the task asks for the tag itself.

github/huginn/huginn missed the release tag in its first correct-page window too. That window was excluded as unstable, and its rerun answered all three fields, so it counts as a pass. Upstream answered huginn in both posted rounds.

## Tasks the controls left out

8 of the 59 tasks have no valid result from both controls, so the core for Spider is 51 tasks (86% of the frozen core):

| Task | Why |
|---|---|
| shopify/lockly.com/lockly-secure-pro-latch-latest-version | the store's product JSON answered 429 through the proxy, both windows and their reruns |
| shopify/stylo.pk/black-casual-softy-for-women-cl5689 | the same |
| mastodon/infosec.exchange/117586958861059725 | the post's API now answers 404 |
| crates/pin-utils | no-tool window unstable: a mid-window key fetch failed through the proxy |
| npm/inquirer | npm's page challenged the reference render through the proxy |
| npm/quote-js-string | the same |
| npm/reserved-identifiers | the same |
| npm/@lingui/message-utils | no-tool window unstable |

The third Shopify task, littleboxindia.com, passed in its rerun. Most of these exclusions come from fetching through shared residential exits. Shopify rate-limits them, npm's Cloudflare challenges some of them, and the proxy now and then refused or timed out a CONNECT. Upstream's run from a single machine excluded none of them. A comparison between Spider and the posted providers uses the tasks both ran.

Before this run, two earlier control attempts were set aside and are not published: one stopped when its headless browser was killed, the other was stopped to rebase onto the current main branch. Neither made a provider call.

## What runs next

Once the account holds at least 105,000 credits, three commands finish the add-on:

    npm run v3 -- pilot --campaign 20261215-spider --providers spider --client wdb-1
    npm run v3 -- run --campaign 20261215-spider --providers spider --client wdb-1
    npm run v3 -- report --campaign 20261215-spider

The pilot is read before the core starts. Worst case for the core is 59 tasks x 2 lanes x 2 calls x 200 credits = 47,200 credits. Expected use is about one call per task per lane. The proxy used about 17,000 credits for the controls and will use roughly that again for the core.

## Spend so far

- Spider scrape calls: none.
- Proxy bandwidth for the controls, from the account's balance: about 17,100 credits ($1.71 at list price).
- Model: no API spend. The controls ran on the operator's own Claude login through the CLI.
