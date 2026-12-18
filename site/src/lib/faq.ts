import { campaigns, featured, featuredReason, latest, rankedIn, ranIn, separate, standing, trackIds, trackNameInline, upcomingFor } from "@/lib/campaigns";
import { listText } from "@/lib/format";

/** Questions people ask about the benchmark. Plain text, because the same words go into the page and its JSON-LD. */

export type Faq = { id: string; q: string; a: string; link?: { href: string; text: string } };

const spiderRuns = campaigns.filter((c) => rankedIn(c, "spider"));
const inLatest = ranIn(latest, "spider");
const spiderApart = latest.tracks.filter((t) => separate(t).some((r) => r.provider === "spider"));
const spiderClosed = latest.tracks.filter((t) => t.closed && !spiderApart.includes(t) && standing(t, "spider").kind === "not-run");
const named = (tracks: typeof latest.tracks): string => listText(tracks.map((t) => trackNameInline(t.id)));
const spiderComing = upcomingFor(latest, "spider").map((u) => ` A run on ${listText(u.tracks.map(trackNameInline))} is under way, on the same tasks, and has no score yet.`).join("");
const spiderAnswer = [
  rankedIn(latest, "spider") ? `Spider has rows in campaign ${latest.name}, drawn the same way as everyone else's. Each is its newest run, and the track pages list when every run was measured.` : `Spider has no ranked row in campaign ${latest.name}.`,
  ...(spiderApart.length ? [`On ${named(spiderApart)}, Web Data Bench ran it separately. Those rows sit below the ranked ones and have no rank.`] : []),
  ...(spiderClosed.length ? [`It was not run on ${named(spiderClosed)}. The tasks for those tracks were not published, so no provider can be added to them.`] : []),
].join(" ");

export const faqs: readonly Faq[] = [
  {
    id: "who-runs-it",
    q: "Who runs Web Data Bench?",
    a: "Spider maintains it. Spider also sells a web data API and is one of the providers measured, so read the results with that in mind. The tasks are frozen before any provider is called, the grader is a script, and every row and the code that made it are public.",
    link: { href: "/methodology#who", text: "How that is kept honest" },
  },
  {
    id: "which-api-is-best",
    q: "Which web data API is best?",
    a: `There is no overall winner here, on purpose. The tracks (${listText(trackIds.map(trackNameInline))}) measure different jobs, and a provider that does well on one can trail on another. Pick the track closest to your own work, check the interval, then check the cost.`,
  },
  ...(featured !== latest && featuredReason
    ? [
        {
          id: "featured-campaign",
          q: `Why does the home page start with campaign ${featured.name} when ${latest.name} is newer?`,
          a: `${featuredReason} Campaign ${latest.name} is the newest by date, and it has its own page and its own charts. Scores from the two cannot be compared, because each used its own tasks.`,
          link: { href: `/${latest.id}`, text: `Campaign ${latest.name}` },
        },
      ]
    : []),
  {
    id: "spider",
    q: inLatest ? "How did Spider do?" : `Why is Spider missing from ${latest.name}?`,
    a: inLatest
      ? spiderAnswer
      : `${latest.ranBy.name} ran campaign ${latest.name} before this fork and did not call Spider in it. Spider's rows in ${listText(spiderRuns.map((c) => c.name).reverse())} are there, ranked like any other.${spiderComing}`,
    link: { href: "/providers/spider", text: "Spider's rows" },
  },
  {
    id: "what-counts",
    q: "When does a task count as finished?",
    a: "When every field the task asked for matches its key. An answer with two fields right and one wrong does not count. A script compares them, and the rules for each kind of field are in the grader's source.",
    link: { href: "/methodology#grading", text: "Grading rules" },
  },
  {
    id: "intervals",
    q: "What does the line through each oval mean?",
    a: "It is the 95% interval. The run draws whole sites at random, many times over, and the interval holds 95% of the scores that come out. Wide lines mean the score leans on a few sites. Some reports give no interval, and their charts say so.",
  },
  {
    id: "compare-campaigns",
    q: "Can I compare a score from one campaign with another?",
    a: "No. Each campaign has its own tasks, so a provider whose score moved between two of them may not have changed at all.",
  },
  {
    id: "cost",
    q: "What is in the cost figure?",
    a: "It depends on the report, so each chart names its unit. On the agent tracks it is usually spend per finished task, counting the calls that failed. Model spend is in the older campaigns and left out of the newest. Prices change, so quote the campaign date with the figure.",
    link: { href: "/methodology#cost", text: "How cost is counted" },
  },
  {
    id: "wrong-settings",
    q: "A provider ran with the wrong settings. What now?",
    a: "Open a pull request that moves its recommended lane to what its public docs advise, and link the docs. The change applies from the next campaign, never to one that has already run.",
    link: { href: "https://github.com/webdatabench/webdatabench/blob/main/CONTRIBUTING.md", text: "Contributing" },
  },
  {
    id: "wrong-key",
    q: "An answer key looks wrong. Can it change?",
    a: "Open an issue with the task id, the key and the official source that disagrees. If the source changed after the keys were frozen, rows from the campaign's own dates keep the frozen key. A later run on v2 is graded on keys read again around that run, and its note gives the score on the original keys too.",
  },
  {
    id: "other-models",
    q: "Would another agent model rank them the same way?",
    a: `Nobody knows yet. Every campaign so far used ${latest.model}, so the comparison between providers is fair under that model and says nothing about a different one.`,
  },
];
