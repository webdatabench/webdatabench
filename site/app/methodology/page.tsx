import Link from "next/link";
import { JsonLd } from "@/components/ds/json-ld";
import { Section } from "@/components/ds/shell";
import { campaigns, latest, separate, trackIds, trackName } from "@/lib/campaigns";
import { absoluteUrl, MAINTAINED_BY, pageMetadata, REPO, repoFile, SITE_NAME, UPSTREAM_REPO } from "@/lib/site";
import { trackInfo } from "@/lib/tracks";

export const metadata = pageMetadata({
  path: "/methodology",
  title: "How a campaign is frozen, run and graded",
  description: "Frozen tasks, one agent, one tool, a script that checks every answer against an official source, and intervals from resampling whole sites. Who runs it and where it came from.",
});

const added = campaigns.some((c) => c.addons.length);
const anySeparate = campaigns.some((c) => c.tracks.some((t) => separate(t).length));

export default function Methodology() {
  return (
    <>
      <JsonLd data={{ "@context": "https://schema.org", "@type": "TechArticle", headline: "How a campaign is frozen, run and graded", url: absoluteUrl("/methodology"), publisher: { "@type": "Organization", name: SITE_NAME } }} />
      <div className="page-head">
        <h1>How a campaign is frozen, run and graded</h1>
        <p className="lede">A campaign is one set of tasks, run once by every provider that can do the job, and graded by a script.</p>
      </div>

      <Section id="who" title="Who runs it">
        <div className="prose">
          <p>Spider maintains the repository and runs the campaigns published from it. {MAINTAINED_BY}</p>
          <p>
            Spider is also one of the providers measured. It gets no separate rules: its adapter calls the public Spider API with the parameters in Spider&apos;s public docs, and its rows are drawn like the rest. Each call is logged with a hash of its response. Anyone can open the rows, run the same tasks with their own keys, and argue with the result in public.
          </p>
        </div>
      </Section>

      <Section id="origin" title="Where it came from">
        <div className="prose">
          <p>
            {SITE_NAME} is a fork of <a href={UPSTREAM_REPO}>scraping-bench</a> by OpenCore, released under the MIT license. The harness, the grader, the task format and campaigns v1 to v3 are their work. Those rows are their runs, and the pages say so.{added ? ` ${SITE_NAME} ran the rows added since, and each carries the date and a note.` : null} Results here and on scrapingbench.com come from different runs, so do not mix the two in one comparison.
          </p>
        </div>
      </Section>

      <Section id="freeze" title="Freezing the tasks">
        <div className="prose">
          <p>
            The task files, the keys, the prompts, the limits and each provider&apos;s settings are hashed before the first call. Nobody edits them afterwards to help or hurt a provider. A change to an adapter or a key lands for the next campaign.
          </p>
          <p>
            Keys come from official sources: a package registry, a project&apos;s own API, a sitemap checked by an independent crawl, or the page itself. If a source gives different answers while a task is running, that task is left out for every provider. Keys that drift after the freeze are listed in the report.
          </p>
          <p>
            A provider that runs weeks after the rest meets keys that have since moved, such as a package version. From December 18, 2026, a later run on v2 is graded on keys read again from the same sources right before and right after it, for any provider. The row&apos;s note also gives its score on the original keys. We added this rule after Spider&apos;s own run of December 15 lost points to moved keys. <a href={repoFile("docs/MEASURE-v2.md")}>The full rule</a> is in the repository.
          </p>
        </div>
      </Section>

      <Section id="agent" title="One agent, one tool">
        <div className="prose">
          <p>
            Each provider is the only tool of the same agent, {latest.model}, with the same prompt, the same call limit and the same deadline. The agent never sees the key. It replies in JSON.
          </p>
          <p>
            Some providers run a second time on the settings their own docs recommend. The charts show default settings, and the track pages give the recommended scores beside them.
          </p>
        </div>
      </Section>

      <Section id="grading" title="Grading">
        <div className="prose">
          <p>
            A task is finished when every field matches. Text ignores case, punctuation and spacing. Versions ignore a leading v. Dates compare by day. Numbers use the tolerance written in the key. The exact rules are in <a href={repoFile("src/grade/index.ts")}>the grader</a> and its tests.
          </p>
        </div>
        <div className="scroller" tabIndex={0} role="region" aria-label="What each track checks">
          <table className="plain">
            <caption>What each track asks, and what its script checks.</caption>
            <thead>
              <tr>
                <th scope="col">Track</th>
                <th scope="col">Asks</th>
                <th scope="col">Checks</th>
              </tr>
            </thead>
            <tbody>
              {trackIds.map((id) => (
                <tr key={id}>
                  <th scope="row">
                    <Link href={`/${id}`}>{trackName(id)}</Link>
                  </th>
                  <td>{trackInfo(id).does}</td>
                  <td>{trackInfo(id).grading}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="intervals" title="Intervals and tiers">
        <div className="prose">
          <p>
            Two tasks on one site tend to pass or fail together, so counting them as separate evidence would make a score look surer than it is. The report resamples whole sites, 10,000 times, and takes the middle 95% of the scores it gets. That is the line through each oval.
          </p>
          <p>
            Each provider is then compared with the best one on the tasks both ran. If the 95% interval of that gap leaves out zero, the gap counts and the oval is open. If not, the two are in the top tier together. The comparisons are exploratory. Testing against whichever provider came first raises the odds of a false alarm, and the reports say so.
          </p>
          <p>Some {latest.name} reports carry no interval. Their charts draw none and claim no tiers.</p>
        </div>
      </Section>

      {anySeparate ? (
        <Section id="separate" title="Rows run separately">
          <div className="prose">
            <p>
              For some tracks OpenCore published its summaries and the source of its test pages, and not the exact tasks. A provider added to one of those tracks is called on the same kinds of page, rebuilt with a different seed. The calls come from another machine, and another checker grades them.
            </p>
            <p>
              That is not the same measurement. The row is drawn below the ranked ones with a box in place of the oval. It gets no rank and no tier, and it does not count as a provider ranked. The note under each chart says what differed. If a provider has run this way more than once, the newest run is the row and each earlier one stays under it with its date and score. Any provider added this way is drawn the same.
            </p>
          </div>
        </Section>
      ) : null}

      <Section id="cost" title="Cost">
        <div className="prose">
          <p>
            The figure to look at is cost per finished task: what was spent on every task, failures included, divided by the tasks the agent finished. Reported charges come first. Where a provider reports none, the cost uses its list price on the date in the repository. Providers with the same score are tied. The lower cost is listed first.
          </p>
          <p>Two units differ, and each chart names its own. Some {latest.name} tracks divide by the tasks the raw response answered, and the API tracks quote a price per 1,000 pages.</p>
        </div>
      </Section>

      <Section id="limits" title="What it cannot tell you">
        <div className="prose">
          <p>
            Each campaign used one agent model, one server and a small set of tasks, many of them documentation and registry pages. The scores describe those tasks on those days. They do not predict how an API does on your sites, so run the tasks that look like yours before you choose.
          </p>
          <p>
            The long version, with every rule and correction, is in <a href={repoFile("docs/METHODOLOGY.md")}>the methodology document</a>. To rerun it, start with <a href={REPO}>the repository</a>.
          </p>
        </div>
      </Section>
    </>
  );
}
