# Campaign files

The site reads every `*.json` here at build time. A new file adds a page at `/<id>`, a download at
`/data/<id>.json`, its charts on the track pages, and its rows on each provider page. Nothing else needs a change.

`src/lib/campaign-schema.ts` is the shape, and a file that does not match fails the build.

## Which campaign is shown first

`src/data/site.json` decides, not the date:

    {
      "featured": "v2",
      "featuredReason": "One sentence on why, printed on the home page, the track pages and in llms.txt."
    }

The home page draws the featured campaign's charts. Each track page draws its chart first and every other campaign's
chart below, under that campaign's own heading and date. Rows from two campaigns never share a chart. To move the
site to another campaign, change `featured` to its id and rewrite the reason. An id with no file here stops the
build.

The newest campaign by `from` date is still called the newest everywhere. When it is not the featured one, the home
page gives it a short section with a link to its page.

## A run that is under way

To say a provider's run has started before its row exists, add an entry under the campaign's id in `site.json`:

    "upcoming": {
      "v3": [{ "provider": "example", "tracks": ["scrape"], "note": "One sentence, printed after the provider's name." }]
    }

On those tracks the chart moves the provider from "Not run in this campaign" to a line that starts "Run under way".
It draws no score, no bar and no date. The entry also appears as `upcoming` in `/data/<id>.json` and in llms.txt.

Delete the entry in the commit that adds the row. The build stops if a provider has both a ranked row and an entry on
one track, and if an entry names a track that takes no later runs.

## Add a campaign

Write `<id>.json` in the campaign shape, or teach `site/scripts/campaigns.mts` to build it from the run's report files.
Scores, intervals and costs come from the report. Leave a value `null` when the report has none. The page then says so.

A track id the site has not seen gets a page named after the id. Give it a name and a description by adding it to
`trackInfos()` in `site/scripts/campaigns.mts`.

## Add rows to a campaign that already ran

There are two kinds, and the site draws them differently. Both need Node 24.3 or later and the bun version in
`package.json`.

### A later run: same frozen tasks, same grader

The row ranks with the others and carries a dagger with its date. For v3 scrape, from the repository root:

1. Copy the run's folders: `results/wb-v3-<add-on campaign>-core/` and `results/campaign-v3/<add-on campaign>/`.
2. Write `v3.json`. Keep the first three arguments, which rebuild what is there now:

       node scripts/v3-site-data.mjs results/wb-v3-20261125-core results/wb-v3-20261125c-core browserbase \
         --addon results/wb-v3-<add-on campaign>-core <provider>

3. In `site/`, run `bun run data`. It writes `addon-v3-<provider>.json` here.
4. Commit the two folders, `src/data/v3.json` and the new file here.

The date, the note, and the score on recommended settings come from the run's own records. If the run left tasks out, or
reached the agent's model another way, the note says so.

For another track, or for a run that has only its report files, make a folder:

    site/src/data/addons/<name>/addon.json
    site/src/data/addons/<name>/search.json    results/<run>/report/summary.json from a v3 task track
    site/src/data/addons/<name>/speed.json     summary.json from an API track
    site/src/data/addons/<name>/scrape.json    the `rerun` object, or one entry of `addons`, from v3.json

`addon.json` says where the rows go:

    {
      "addsTo": "v3",
      "campaign": "20261215a",
      "date": "2026-12-15",
      "note": "One sentence on why it ran later, shown under each chart.",
      "providers": [{ "id": "example", "name": "Example" }],
      "tracks": { "search": "search.json", "speed": "speed.json" }
    }

Then run `bun run data` in `site/`. It writes `addon-<name>.json` here.

For v2, the tasks and runners of all four tracks are published, so a provider can be added to any of them. Measure
the run in a build that holds the posted rows beside the new ones (`scripts/v2-spider-measure.mjs` is one), then
copy one entry of `tracks` from that build's `summary.json` for each track:

    site/src/data/addons/<name>/addon.json     "addsTo": "v2", and "sources" for the run's folders in results/
    site/src/data/addons/<name>/search.json    the search entry of `tracks` in the build's summary.json
    site/src/data/addons/<name>/map.json       the map entry
    site/src/data/addons/<name>/crawl.json     the crawl entry

`addon.json` may also hold `"notes": { "search": ["One sentence."] }`, printed under that track's table. Only the
rows of the providers `addon.json` names are taken. Every other row in the file must be the row the site
already shows, with the same tasks, score and tier, or the build stops. A gap to the best provider that rules out
chance comes across with the row. If the new provider leads a track that has posted gaps, or moves another provider's
tier, the whole track has to change together: rebuild `src/data/results.json` from the build instead.

A rerun of a provider that already has a row is the exception. Its data file carries `standing`, every ranked
provider's tier and gaps as the run's build computed them, and the newest rerun's `standing` applies to the track. So a
rerun can take or lose the lead with no file rebuilt by hand. No score moves.

A provider that already has a row on the track can be run again. Its posted row is never replaced in the build: it
stays under the provider's own id, and the later run gets another id beside it. Tell `addon.json` which id holds the
later row:

    "providers": [{ "id": "example", "name": "Example" }],
    "rowIds": { "example": "example-20261215" }

The site then shows the later run as the provider's row, ranked and dated, and draws the posted row under it as the
earlier run, smaller, with its own date. The posted row in the file is still checked against the row the site shows.

### A separate run: rebuilt pages, another checker, another machine

This is not the same measurement, so the row sits below the ranked ones under "Run separately". It has no rank and no
tier, and it does not count as a provider ranked.

1. Copy the run's files into a folder named after the run. Name each file after its track: `speed.json`,
   `rendering.json`, `fidelity.json`, `freshness.json` or `extraction.json`.

       site/src/data/addons/<name>/<run id>/<track>.json

2. In `site/`, run `bun run data`. It writes `addon-<name>-<run id>.json` here.
3. Commit the folder and the new file here.

To add a second run, add its folder beside the first and leave the first in place. The site draws the newest run as the
row and each earlier one as a smaller, dated line under it. Order comes from `date`, then from the file's `campaign`,
which must differ from run to run.

Each file has the shape of `src/data/provider-tracks/<track>.json`, with one more object:

    "separateRun": {
      "date": "2026-12-16",
      "pages": "One sentence on how the pages differ.",
      "checker": "One sentence on how the checker differs.",
      "client": "One sentence on where the calls came from.",
      "changed": "Only on a run that follows another. One sentence on what changed since."
    }

The site prints these sentences as they are, under each chart. Make each one clear by itself, because the home page
leaves out any that differ from track to track. A file without `separateRun` stops the build, and so does a second run
without `changed`.

The site already has a name for every provider in a campaign. For any other provider, put an `addon.json` in
`<name>/` that holds only the name:

    { "providers": [{ "id": "example", "name": "Example" }] }

### Either kind

The provider leaves the "Not run in this campaign" list on the tracks where it now has a row, and the download includes
the rows. Run `bun run test` and `bun run build` before you push. To take a run out, delete its folder or rebuild
`v3.json` without it, then delete its `addon-*.json` here.
