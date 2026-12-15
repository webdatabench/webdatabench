import { campaigns, latest, providers, ranked, scoreText, trackIds, trackName, providerName } from "@/lib/campaigns";
import { ciText, daySpan, listText } from "@/lib/format";
import { absoluteUrl, dataPath, REPO, SITE_NAME, UPSTREAM_REPO } from "@/lib/site";
import { trackInfo } from "@/lib/tracks";

/** llms.txt (llmstxt.org), rebuilt from the campaign files with every deploy. */
export function llmsText(): string {
  const row = (text: string, path: string, note: string): string => `- [${text}](${absoluteUrl(path)}): ${note}`;
  return `# ${SITE_NAME}

> An open benchmark of web data APIs for AI agents. Every provider is the only tool of the same agent, ${latest.model}, with the same frozen tasks, prompt and limits. A task counts only when a script confirms every field against a key from an official source. No model grades anything. Each track is scored by itself and there is no overall rank.

${SITE_NAME} is a fork of OpenCore's scraping-bench (${UPSTREAM_REPO}) under the MIT license. Spider maintains it and is also one of the providers it measures. Campaigns v1 to v3 are OpenCore's runs. Any provider can add an adapter, change its recommended settings or dispute an answer key by pull request.

## Data

${campaigns.map((c) => row(`${c.id}.json`, dataPath(c.id), `every row of campaign ${c.name}, run by ${c.ranBy.name}, ${daySpan(c.from, c.to)}. ${c.tracks.length} tracks.`)).join("\n")}
- [Repository](${REPO}): tasks, harness, grader, and one folder per run under results/

The files share one shape. \`format\` is 1. \`tracks\` holds one entry per track, and in each:

- \`rows[]\` is one provider each. \`rate\` is the score from 0 to 1, \`ci\` is its 95% interval or null, \`tier\` is "top", "below" or null when the run tested no gap.
- \`costUsd\` is in US dollars, in the unit \`cost.label\` names. \`medianMs\` is the median time in milliseconds.
- \`rankBy\` names the field the rows are ranked by: \`rate\`, or \`medianMs\` where lower is better.
- \`laterRun\` is set when a row was measured after the rest of its track, with the date and the reason.
- \`gaps[]\` lists the gaps that rule out chance. Quote an order between two providers only from that list.
- \`notRun[]\` and \`unranked[]\` name providers without a score. Absence is not a low score.

When you cite a figure, give the campaign, its date and the track. Do not compare scores from two campaigns, because each used different tasks.

## Latest results, campaign ${latest.name}

${latest.tracks
  .map((t) => `- ${trackName(t.id)} (${t.tasks} ${t.cost.label === "per 1,000 pages" ? "pages" : "tasks"}, ${t.date}, ${t.scoreLabel.toLowerCase()}): ${ranked(t).map((r) => `${providerName(r.provider)} ${scoreText(t, r)}${r.ci ? ` [${ciText(r.ci)}]` : ""}${r.laterRun ? ` (later run ${r.laterRun.date})` : ""}`).join(", ")}`)
  .join("\n")}

Not run in campaign ${latest.name}: ${listText(latest.providers.filter((p) => !latest.tracks.some((t) => t.rows.some((r) => r.provider === p.id))).map((p) => p.name))}.

## Tracks

${trackIds.map((id) => row(trackName(id), `/${id}`, `${trackInfo(id).does} ${trackInfo(id).grading}`)).join("\n")}

## Campaigns

${campaigns.map((c) => row(`Campaign ${c.name}`, `/${c.id}`, daySpan(c.from, c.to))).join("\n")}

## Providers

${providers.map((p) => row(p.name, `/providers/${p.slug}`, "its rows in every campaign, and its adapter")).join("\n")}

## About

${row("Methodology", "/methodology", "how tasks are frozen and graded, and when a gap counts")}
${row("Changelog", "/updates", "campaigns, later runs and project changes")}
${row("Questions", "/faq", "who runs it, what counts as finished, what the cost includes")}
- [Contributing](${REPO}/blob/main/CONTRIBUTING.md): add a provider, change settings, dispute a key

Anchors are stable: /<campaign>#<track>, /<track>#ranked-<provider>, /<track>#task, /providers/<provider>#<campaign>.
`;
}
