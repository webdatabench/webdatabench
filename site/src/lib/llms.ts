import type { Campaign } from "@/lib/campaign-schema";
import { campaigns, featured, featuredReason, latest, ordered, providers, ranked, scoreText, separate, shortfall, trackIds, trackName, trackNameInline, providerName } from "@/lib/campaigns";
import { ciText, daySpan, listText } from "@/lib/format";
import { absoluteUrl, dataPath, REPO, SITE_NAME, UPSTREAM_REPO } from "@/lib/site";
import { rateLimits } from "@/lib/rate-limits";
import { trackInfo } from "@/lib/tracks";

/** One campaign's rows, a line a track, then who was not run and whose run is under way. */
function results(c: Campaign): string {
  const notRun = c.providers.filter((p) => !c.tracks.some((t) => t.rows.some((r) => r.provider === p.id))).map((p) => p.name);
  const coming = (c.upcoming ?? []).map((u) => `${providerName(u.provider)} on ${listText(u.tracks.map(trackNameInline))}`);
  return [
    c.tracks
      .map((t) => `- ${trackName(t.id)} (${t.tasks} ${t.cost.label === "per 1,000 pages" ? "pages" : "tasks"}, ${t.date}, ${t.scoreLabel.toLowerCase()}): ${ranked(t).map((r) => `${providerName(r.provider)} ${scoreText(t, r)}${r.ci ? ` [${ciText(r.ci)}]` : ""}${r.laterRun ? ` (later run ${r.laterRun.date}${r.tasks < t.tasks ? `, scored on ${r.tasks} of ${t.tasks}` : ""}${(r.earlier ?? []).map((e) => `; earlier run ${e.date}: ${scoreText(t, { ...e, laterRun: null })}`).join("")})` : ""}`).join(", ")}${separate(t).map((r, i) => `${i ? ", " : ". Run separately, not ranked, newest first: "}${providerName(r.provider)} ${scoreText(t, r)} (${[r.separateRun.date, shortfall(t, r)].filter(Boolean).join(", ")})`).join("")}`)
      .join("\n"),
    ...(notRun.length ? [`Not run in campaign ${c.name}: ${listText(notRun)}.`] : []),
    ...(coming.length ? [`Run under way in campaign ${c.name}, on the same tasks, with no score yet: ${listText(coming)}.`] : []),
  ].join("\n\n");
}

/** llms.txt (llmstxt.org), rebuilt from the campaign files with every deploy. */
export function llmsText(): string {
  const row = (text: string, path: string, note: string): string => `- [${text}](${absoluteUrl(path)}): ${note}`;
  const added = campaigns.flatMap((c) => c.addons);
  return `# ${SITE_NAME}

> An open benchmark of web data APIs for AI agents. Every provider is the only tool of the same agent, ${latest.model}, with the same frozen tasks, prompt and limits. A task counts only when a script confirms every field against a key from an official source. No model grades anything. Each track is scored by itself and there is no overall rank.

${SITE_NAME} is a fork of OpenCore's scraping-bench (${UPSTREAM_REPO}) under the MIT license. Spider maintains it and is also one of the providers it measures. Campaigns v1 to v3 are OpenCore's runs.${added.length ? ` ${SITE_NAME} ran the rows added since, from ${listText(added)}.` : ""} Any provider can add an adapter, change its recommended settings or dispute an answer key by pull request.

## Data

${campaigns.map((c) => row(`${c.id}.json`, dataPath(c.id), `every row of campaign ${c.name}, run by ${c.ranBy.name}, ${daySpan(c.from, c.to)}. ${c.tracks.length} tracks.`)).join("\n")}
- [Repository](${REPO}): tasks, harness, grader, and one folder per run under results/

The files share one shape. \`format\` is 1. \`tracks\` holds one entry per track, and in each:

- \`rows[]\` is one provider each. \`rate\` is the score from 0 to 1, \`ci\` is its 95% interval or null, \`tier\` is "top", "below" or null when the run tested no gap.
- \`costUsd\` is in US dollars, in the unit \`cost.label\` names. \`medianMs\` is the median time in milliseconds.
- \`rankBy\` names the field the rows are ranked by: \`rate\`, or \`medianMs\` where lower is better. Rows with the same value are tied, and are listed by the lower \`costUsd\`.
- \`laterRun\` is set when a row was measured after the rest of its track, with the date and the reason. \`earlier[]\` on such a row holds the provider's earlier runs on the same tasks, as they were posted.
- \`separateRun\` is set when a row comes from a run of its own, on rebuilt pages, with another checker and another machine. It gives the \`campaign\`, the \`date\` and what differs in \`pages\`, \`checker\` and \`client\`. Do not rank such a row against the others, and do not count it among the providers ranked. A provider can have several such rows on one track, newest first. Quote the newest, and \`changed\` says what changed since the run before it. The field is null on every other row.
- \`gaps[]\` lists the gaps that rule out chance. Quote an order between two providers only from that list.
- \`notRun[]\` and \`unranked[]\` name providers without a score. Absence is not a low score.
- \`closed\` says why no provider can be added to a track, or is null. \`addons[]\`, beside \`tracks\`, lists the later and separate runs whose rows were merged in.
- \`upcoming[]\`, beside \`tracks\`, names each \`provider\` whose run on the listed \`tracks\` is under way. It has no score there yet, so do not quote or guess one. The entry goes when the row lands.

When you cite a figure, give the campaign, its date and the track. Do not compare scores from two campaigns, because each used different tasks.

${featured === latest ? "" : `## Featured results, campaign ${featured.name}

${featuredReason ? `${featuredReason} ` : ""}Campaign ${latest.name} is the newest by date and follows below.

${results(featured)}

`}## Latest results, campaign ${latest.name}

${results(latest)}

## Tracks

${trackIds.map((id) => row(trackName(id), `/${id}`, `${trackInfo(id).does} ${trackInfo(id).grading}`)).join("\n")}

## Rate limits

Published by each provider and read on ${rateLimits.checked}, not measured here. Requests a minute on the first paid plan, then on the highest plan sold without a sales call. Limits printed per second are multiplied by 60.

${rateLimits.perMinute.map((r) => `- ${providerName(r.provider)}: ${r.first.perMinute} (${r.first.plan}), ${r.top.perMinute} (${r.top.plan}). ${r.url}`).join("\n")}
${rateLimits.atOnce.map((r) => `- ${providerName(r.provider)}, requests at once: ${r.first.requests} (${r.first.plan}), ${r.top.requests} (${r.top.plan}). ${r.url}`).join("\n")}

## Campaigns

${ordered.map((c) => row(`Campaign ${c.name}`, `/${c.id}`, `${daySpan(c.from, c.to)}${featured !== latest && c === featured ? ". Shown first on the results and track pages" : ""}${featured !== latest && c === latest ? ". The newest" : ""}`)).join("\n")}

## Providers

${providers.map((p) => row(p.name, `/providers/${p.slug}`, "its rows in every campaign, and its adapter")).join("\n")}

## About

${row("Results", "/results", "every chart of the featured campaign, the task behind each track, rate limits and the API tracks")}
${row("Methodology", "/methodology", "how tasks are frozen and graded, and when a gap counts")}
${row("Changelog", "/updates", "campaigns, later runs and project changes")}
${row("Questions", "/faq", "who runs it, what counts as finished, what the cost includes")}
- [Contributing](${REPO}/blob/main/CONTRIBUTING.md): add a provider, change settings, dispute a key

On a track page the featured campaign's chart is first and each other campaign's chart follows under its own heading. Anchors are stable: /results#<track>, /results#rate-limits, /<campaign>#<track>, /<track>#ranked-<provider>, /<track>#ranked-<campaign>, /<track>#separate-<provider>, /<track>#task, /providers/<provider>#<campaign>.
`;
}
