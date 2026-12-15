# Campaign files

The site reads every `*.json` here at build time. A new file adds a page at `/<id>`, a download at
`/data/<id>.json`, its charts on the home and track pages, and its rows on each provider page. The newest campaign by
`from` date leads the home page. Nothing else needs a change.

`src/lib/campaign-schema.ts` is the shape, and a file that does not match fails the build.

## Add a campaign

Write `<id>.json` in the campaign shape, or teach `site/scripts/campaigns.mts` to build it from the run's report files.
Scores, intervals and costs come from the report. Leave a value `null` when the report has none. The page then says so.

A track id the site has not seen gets a page named after the id. Give it a name and a description by adding it to
`trackInfos()` in `site/scripts/campaigns.mts`.

## Add rows to a campaign that already ran

For a provider measured later on the same frozen tasks, make a folder with the run's own report files:

    site/src/data/addons/<name>/addon.json
    site/src/data/addons/<name>/search.json    results/<run>/report/summary.json from a v3 task track
    site/src/data/addons/<name>/speed.json     summary.json from an API track
    site/src/data/addons/<name>/scrape.json    the `rerun` object scripts/v3-site-data.mjs writes into v3.json

`addon.json` says where the rows go:

    {
      "addsTo": "v3",
      "campaign": "20261215a",
      "date": "2026-12-15",
      "note": "One sentence on why it ran later, shown under each chart.",
      "providers": [{ "id": "example", "name": "Example" }],
      "tracks": { "search": "search.json", "speed": "speed.json" }
    }

Then run `bun run data` in `site/`. It writes `addon-<name>.json` here. Each of its rows gets a dagger with the date
and the note, the provider leaves the "not run" list for that track, and the download includes the rows.
