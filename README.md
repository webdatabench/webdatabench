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
