# Web Data Bench

Web Data Bench grades web data APIs on whether an AI agent got the job done with them. Each provider is the only tool of the same agent, with the same prompt and the same limits. The agent has to return specific facts: a page's first heading, a package version, every URL in a docs section. A script checks every answer against a key from an official source. No model grades anything.

Results: [webdatabench.org](https://webdatabench.org) · [How it's measured](docs/METHODOLOGY.md) · [Add or fix a provider](CONTRIBUTING.md)

## Who runs it

Spider maintains this repository and runs the published campaigns. Spider is also one of the providers it measures. To keep that honest:

- Every provider runs the same frozen tasks, the same agent and the same grader. The tasks for a campaign are fixed before any provider is called.
- Every call is logged with a hash of its response, so a row can be checked against what came back.
- Any provider can open a pull request to add an adapter, change its own settings to what its docs recommend, or dispute an answer key. The reasoning goes in the pull request, where anyone can read it.
- Spider's adapter calls the public `api.spider.cloud` endpoints with the parameters from Spider's public docs, the same way every other adapter calls its provider.

## Where it comes from

This is a fork of [scraping-bench](https://github.com/opencoredev/scraping-bench) by OpenCore, released under the MIT license. The harness, the grader, the task format and the v1 to v3 campaign records are their work, and the full history is kept. Web Data Bench adds its own campaigns, site and automation on top. Results from the two projects come from different runs, so compare them with care.

## Tracks

| Track | What the agent must do |
|---|---|
| Scrape | Read one page and return facts from it |
| Search | Find a page from a question and return facts from it |
| Map | List every URL in a site section |
| Crawl | Return the content of every page in a site section |

The v3 provider tracks add speed, JavaScript rendering, output fidelity, freshness and extraction, measured on hosted test pages whose answers are known.

## Run it

You need Node 24, keys for the providers you want to test (see [.env.example](.env.example)), and an OpenAI-compatible `/v1/chat/completions` endpoint that serves `claude-haiku-5-5`. The client defaults to `http://127.0.0.1:8317` and reads its key from `ANTHROPIC_AUTH_TOKEN`.

```sh
npm ci
npm test
npm run v3 -- --help
```

### The agent model endpoint

The posted v3 campaigns reached Claude Haiku 5.5 through an OpenAI-compatible proxy. `scripts/model-shim.mjs` is a second way to serve the same endpoint, from the Claude Code CLI on your own Claude login. It has no runtime dependencies.

```sh
export MODEL_SHIM_TOKEN="$(openssl rand -hex 24)"   # 32 characters or more
node scripts/model-shim.mjs &
ANTHROPIC_AUTH_TOKEN="$MODEL_SHIM_TOKEN" npm run v3 -- controls --campaign <id>
```

Each harness conversation becomes one live CLI session. The harness's system prompt replaces Claude Code's, every built-in tool is off, and the session loads no settings, hooks, plugins, CLAUDE.md or MCP servers. The harness's tools (`scrape` and `read_more` in v3; `search`, `scrape`, `map` or `crawl` and `read_more` in v2) reach the model as native tool calls through a small MCP server the shim starts. The shim never runs a tool itself. It hands each call to the harness as an OpenAI `tool_calls` reply, then gives the harness's result back to the waiting session. `temperature` is not sent because Haiku 5.5 rejects it. Thinking is off and the output limit comes from the request's `max_tokens`.

The prompt is close to the upstream one but not identical. The CLI adds a one-line identity before the system prompt, a short environment block with the working directory, platform, date and model name, and the signed-in account's email as context. Tool names reach the model as `mcp__tools__scrape` and `mcp__tools__read_more`. A campaign graded this way records `modelBackend: "claude-cli"` in every run manifest. Its provider rows publish only after the fidelity gate passes: its own controls must match a posted campaign's controls on the same tasks (`npm run v3 -- fidelity --campaign <id> --against <posted>`), and the core run records the result as `fidelity` in its manifest.

The shim serves one person's login to the harness on the same machine and nothing else:

- It listens on 127.0.0.1 only. It refuses any client that is not loopback, any request with an `Origin` header and any `Host` other than 127.0.0.1, localhost or [::1] on its port, so a web page can't reach it.
- `MODEL_SHIM_TOKEN` is required, at least 32 characters, and compared in constant time. The shim never prints it and doesn't pass it to the CLI.
- It accepts only `claude-haiku-5-5`, only the harness's tools and `max_tokens` up to `MODEL_SHIM_MAX_TOKENS` (4096). `MODEL_SHIM_MAX_SESSIONS` (8) caps live conversations and `MODEL_SHIM_MAX_CALLS` (20000) caps requests per process.
- Each session runs in a new empty temporary directory, so text from a scraped page can't make the model read or run anything on the machine.

Each person runs the shim with their own Claude login. The maintainers' shim is never exposed or offered to anyone else. `MODEL_SHIM_CLAUDE_CMD` names the CLI command, `claude` by default. It is split like a shell would split it, so a wrapper followed by `--` works.

### Harness egress through a proxy

The harness fetches answer keys from official APIs, checks robots.txt and renders every task page in a headless browser before and after each task window. To send all of that through a forward proxy, set `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1`. Node's fetch and `gh` read the variable, and the browser gets it as Playwright's launch `proxy`. A live command refuses to start if `HTTPS_PROXY` is set without `NODE_USE_ENV_PROXY=1`, and `WDB_REQUIRE_PROXY=1` makes a proxy mandatory. List hosts that should go direct, such as a provider's API and 127.0.0.1, in `NO_PROXY`.

Chromium sends proxy credentials only after the proxy challenges it with a 407. Some proxies answer an unauthenticated CONNECT with another status, and the browser then reports a failed tunnel. So when the proxy URL carries credentials, the harness points the browser at a small relay on 127.0.0.1. The relay adds the credentials to every request and passes bytes through unchanged. It never connects to a target itself. A refused CONNECT reaches the browser as a 502, and the render's own retry handles it.

Stored provider responses aren't in this repository. They hold full copies of third-party pages. `calls.jsonl` records each response's SHA-256 instead.

## What's here

| Path | What it holds |
|---|---|
| `src/` | The harness: tasks, provider adapters (`src/adapters/`), agent, runner and grader |
| `src/v3/` | The v3 campaign runner, fixtures, oracle and grading |
| `measure/` | Answer-in-response check, agent replay, page coverage and statistics |
| `tasks/` | Frozen task sets |
| `results/` | One folder per run: calls, results, manifest and summary |
| `site/` | The results site |

## License

[MIT](LICENSE). Tasks, grader, harness and result rows are free to reuse.
