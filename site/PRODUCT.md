# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Engineers choosing a web data API for an AI agent, researchers checking a benchmark's method, provider teams checking their own rows, and AI agents that read the site or its JSON to answer questions about web data APIs.

## Product Purpose

Web Data Bench grades web data APIs on whether an AI agent finished a task with them. Each provider is the only tool of the same agent, with the same prompt and limits. A script checks every answer against a key from an official source. The site publishes each campaign's rows, intervals, tiers and costs, and the JSON behind them.

## Positioning

A benchmark scored by script against official keys, with frozen tasks, logged calls and every row downloadable. It is maintained by Spider, which is also a measured provider, so every provider is styled and treated the same.

## Operating Context

Campaigns are frozen task sets run on a date. Tracks: scrape, search, map, crawl, documents, and the provider tracks speed, JavaScript rendering, output fidelity, freshness and extraction. The v1 to v3 records are OpenCore's runs from the upstream project opencoredev/scraping-bench. Web Data Bench campaigns run separately and will add their own campaign files.

## Capabilities and Constraints

- Every number on the site comes from a JSON file in `src/data`. A new campaign renders from a new file in `src/data/campaigns/`.
- Providers that were not run in a campaign are named with the reason.
- The public-repository rules in CONTRIBUTING.md apply to every file here.

## Brand Commitments

- Name: Web Data Bench, at webdatabench.org. Repo: github.com/webdatabench/webdatabench.
- Footer and about text: "Maintained by Spider. Every provider runs the same tasks and grader. Send a pull request to add or fix an adapter." The site writes "Every ranked provider" while any row comes from a separate run.
- Credit OpenCore and link opencoredev/scraping-bench.
- Nothing of scrapingbench's brand, copy, layout, illustrations or fonts.
- No highlight, badge or special position for Spider. No superlatives.

## Evidence on Hand

Campaign summaries in `src/data/` (v3.json, v3-tracks/, provider-tracks/, results.json, results-v1.json) and the run records in `../results/`. OpenCore did not run Spider in v3. A v3 row for Spider, or for any provider added since, comes from an add-on run and is marked as a later run or a separate run.

## Product Principles

1. Honest above everything: every figure is sourced, every gap is labelled.
2. Every provider is drawn the same way.
3. Agents are a first-class reader: JSON-LD, JSON downloads, llms.txt, stable anchors.
4. A campaign is a file: no code change to publish the next one.
5. The campaign shown first is a setting in `src/data/site.json`, with its reason printed. The newest campaign is always named as the newest.
