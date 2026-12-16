# Contributing

Providers, researchers and users are all welcome here. Most pull requests fall into one of four kinds.

## Add a provider

1. Write the adapter in `src/adapters/<id>.ts`. Follow the shape in `src/adapters/index.ts` and copy the timeout, signal and error handling from an existing adapter such as `firecrawl.ts`. Use global `fetch`. No SDKs and no client retries.
2. Add list prices to `src/adapters/pricing.ts`, with the source URL and the date you read them.
3. Write `providers/<id>.config.md`: the endpoints, the default lane, and a recommended lane if your docs suggest different settings.
4. Add the key name to `.env.example`.
5. Check the adapter against the real API with `npm run quick -- --provider <id> --limit 3`, then without `--limit`. It takes minutes, needs no model, and shows each miss with a reason. See "Check your adapter in minutes" in the README. Its output is a diagnostic and never goes in a pull request as a result.
6. Run `scripts/ci.sh`. It runs the leak checks, the tests and the site build, the same checks the maintainers run on every pull request. The adapter tests run with no network.

The maintainers run the new provider in the next campaign. Your adapter gets no early or private runs.

## Change your own settings

A provider may move its recommended lane to whatever its public docs recommend. Link the docs in the pull request. A change lands for the next campaign, never for one that has already run.

## Dispute an answer key

Open an issue or pull request with the task id, the key, and the official source that shows a different answer. Keys come from official sources only: a package registry, a project's own API, or the page itself. If the source moved after the freeze date, the frozen key stays the headline and the drift is reported beside it.

## Fix the harness or the site

Bugs, tests and site fixes are welcome. Anything that changes how a score is computed needs a written reason and lands for the next campaign.

## Ground rules

- Tasks are frozen per campaign. Nobody edits a task to help or hurt a provider.
- Never commit a key, a token or a stored page body. CI runs gitleaks and a leak scan on every pull request.
- Results rows come only from campaign runs. Hand-edited rows are refused.
