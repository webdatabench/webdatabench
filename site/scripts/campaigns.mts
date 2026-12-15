// Writes the files every page reads, from the harness's own report files:
//   src/data/campaigns/<id>.json   one campaign each, in the shape src/lib/campaign-schema.ts checks
//   src/data/campaigns/addon-*.json   rows measured later on a campaign's frozen tasks
//   src/data/providers.json        each provider's adapter and settings file
//   src/data/tracks.json           each track's definition and one real task from a frozen set
//
//   bun run data            write them
//   bun run data --check    write nothing; exit 1 when a committed file differs (test/campaigns.test.mts runs this)
//
// Scores, intervals, costs and times are copied, never computed. Anything a report does not give stays null, and the
// page says so. To publish an add-on run, put its report files in src/data/addons/<name>/ beside an addon.json that
// says which campaign it adds to (src/data/campaigns/README.md), then run this.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import v1Raw from "@/data/results-v1.json";
import { addonSchema, campaignSchema, type Addon, type Campaign, type CampaignTrack, type Row } from "@/lib/campaign-schema";
import { probeSchema, probes, type Probe } from "@/lib/provider-tracks";
import { publishable, results, type Results } from "@/lib/results";
import { providerName, rerunSchema, v3, type V3Interval, type V3Rerun } from "@/lib/v3";
import { trackSchema, v3Tracks, type V3Track } from "@/lib/v3-tracks";

const site = fileURLToPath(new URL("../", import.meta.url));
const repo = join(site, "..");
const UPSTREAM = { name: "OpenCore", url: "https://github.com/opencoredev/scraping-bench" };
const MODEL = "Claude Haiku 5.5";

const pair = (ci: V3Interval | undefined): [number, number] | null => (ci && ci[0] !== null && ci[1] !== null ? [ci[0], ci[1]] : null);
const dayOf = (campaign: string): string => `${campaign.slice(0, 4)}-${campaign.slice(4, 6)}-${campaign.slice(6, 8)}`;
const blank = { ci: null, tier: null, p95Ms: null, responseRate: null, settings: "default settings", recommended: null, breakdown: [], laterRun: null } satisfies Partial<Row>;

const RESAMPLED = "The 95% interval comes from resampling whole sites, so tasks on one site count together.";
const NO_INTERVAL = "This track's report gives no interval, so none is drawn and no gap is called.";

/* v3 scrape: results/wb-v3-20261125-core, agent mode, default lane. */

/** The setting names a recommended request switches on. */
const requestText = (request: Record<string, unknown>): string => Object.entries(request).map(([k, v]) => (v === true ? k.split(".").at(-1) : `${k.split(".").at(-1)}: ${String(v)}`)).join(", ");

function scrapeRow(entry: V3Rerun["entry"], agent: { rate: number | null; successes: number; tasks: number; operatorCi: V3Interval }): Row {
  if (agent.rate === null) throw new Error(`${entry.provider} has no agent score`);
  return { ...blank, provider: entry.provider, rate: agent.rate, successes: agent.successes, tasks: agent.tasks, ci: pair(agent.operatorCi), costUsd: entry.cost.perSolvedAgent, medianMs: entry.latency.p50Ms, p95Ms: entry.latency.p95Ms, responseRate: entry.raw.rate };
}

const laterScrape = (r: V3Rerun): Row => scrapeRow(r.entry, r.agent);

function scrapeTrack(): CampaignTrack {
  const { fairness, controls, notRun, notRanked } = v3.summary;
  const lane = (id: "default" | "recommended") => fairness.lanes.find((l) => l.lane === id)?.agent ?? [];
  const entry = (provider: string, id: "default" | "recommended") => fairness.entries.find((e) => e.provider === provider && e.lane === id);
  const rows = lane("default").map((s): Row => {
    const e = entry(s.provider, "default");
    if (!e) throw new Error(`no default entry for ${s.provider}`);
    const better = lane("recommended").find((r) => r.provider === s.provider);
    const request = v3.recommended.find((r) => r.provider === s.provider)?.request ?? {};
    return { ...scrapeRow(e, s), tier: s.tier, recommended: better && better.rate !== null ? { rate: better.rate, ci: pair(better.operatorCi), settings: requestText(request) } : null };
  });
  if (v3.rerun) {
    const again = v3.rerun;
    const row: Row = { ...laterScrape(again), settings: "redirects followed", laterRun: { campaign: again.campaign, date: dayOf(again.campaign), note: "Rerun on the same 59 tasks with redirects followed. Its Fetch endpoint does not follow them unless asked, and 6 calls in the first run came back as a redirect." } };
    rows.splice(0, rows.length, ...rows.filter((r) => r.provider !== again.provider), row);
  }
  return {
    id: "scrape",
    campaign: v3.campaign,
    runId: v3.runId,
    date: dayOf(v3.campaign),
    tasks: fairness.eligibleTasks,
    rankBy: "rate",
    scoreLabel: "Tasks the agent finished",
    scoreNote: `Each page asks for three fields, and all three must match. The agent ran every task ${fairness.agentRuns} times on default settings, so a score is the mean of ${fairness.agentRuns} runs. Keys were read from each site's own live API while the run was going.`,
    intervalNote: RESAMPLED,
    cost: { label: "per finished task", note: "What the provider charged for every call, failures included, divided by the tasks the agent finished. The model's own cost is not in it." },
    rows,
    unranked: notRanked.map((n) => ({ provider: n.provider, reason: `stopped by a billing refusal after ${n.finishedEligible} of ${n.of} tasks` })),
    notRun: notRun.map((n) => ({ provider: n.provider, reason: n.reason })),
    controls: controls.flatMap((c) => (c.onEligible.rate === null ? [] : [{ name: c.control === "no-tool" ? "Model with no tool" : "Model given the right page", rate: c.onEligible.rate }])),
    gaps: lane("default").flatMap((s) => (s.tier === "below" && s.gap && s.gap.difference !== null && pair(s.gap.operatorCi) ? [{ provider: s.provider, reference: s.gap.leader, difference: s.gap.difference, ci: pair(s.gap.operatorCi) as [number, number] }] : [])),
    notes: [],
  };
}

/* v3 search, documents, map and crawl: the v3-tracks report summaries. */

function taskRow(p: V3Track["providers"][number]): Row {
  if (p.agentShared === null || p.rawShared === null) throw new Error(`${p.provider} is ranked without a shared score`);
  return { ...blank, provider: p.provider, rate: p.agentShared, successes: null, tasks: p.rawShared.tasks, costUsd: p.usdPerSolvedRawTask, medianMs: p.latencyMs.p50, p95Ms: p.latencyMs.p95, responseRate: p.rawShared.rate };
}

const taskTrack = (t: V3Track): CampaignTrack => ({
  id: t.track,
  campaign: t.campaign,
  runId: t.runId,
  date: dayOf(t.campaign),
  tasks: t.sharedTasks,
  rankBy: "rate",
  scoreLabel: "Tasks the agent finished",
  scoreNote: `Scored on the ${t.sharedTasks} tasks every ranked provider ran, out of ${t.frozenTasks} frozen. The agent ran each one three times, so a score covers ${t.agentSharedRuns} runs.`,
  intervalNote: NO_INTERVAL,
  cost: { label: "per answered task", note: "This report divides provider spend by the tasks the raw response answered, with no agent in the loop. A provider whose responses answered none has no cost here." },
  rows: t.providers.filter((p) => p.status === "ranked").map((p) => {
    const again = t.reruns.get(p.provider);
    return { ...taskRow(p), laterRun: again ? { campaign: again.campaign, date: dayOf(again.campaign), note: `Run again by itself on the same ${t.frozenTasks} tasks. Its first run was cut short when two tracks called it at once and it allows one request at a time.` } : null };
  }),
  unranked: t.providers.filter((p) => p.status !== "ranked").map((p) => ({ provider: p.provider, reason: `${(p.note ?? "stopped early").replace(/ at \S+$/, "")}, after ${p.tasks} of ${t.sharedTasks} tasks` })),
  notRun: t.leftOut.map((l) => ({ provider: l.provider, reason: l.reason })),
  controls: [{ name: "Model with no tool", rate: t.controls.noTool }, { name: "Model given the right page", rate: t.controls.correctPage }],
  gaps: [],
  notes: [],
});

/* The provider tracks: one call per hosted page, no agent. */

const PROBE_IDS: Record<Probe["probe"], string> = { speed: "speed", rendering: "rendering", fidelity: "fidelity", freshness: "freshness", extraction: "extraction", "extraction-hard": "extraction-hard" };

const probeRow = (p: Probe["providers"][number]): Row => ({
  ...blank,
  provider: p.provider,
  rate: p.passRate,
  successes: p.pass,
  tasks: p.calls,
  costUsd: p.usdPer1k,
  medianMs: p.p50Ms,
  p95Ms: p.p95Ms,
  settings: p.costBasis === "reported" ? "price as reported" : p.costBasis === "list-price" ? "price from its list" : "price as reported and from its list",
  breakdown: Object.entries(p.families).map(([name, f]) => ({ name, pass: f.pass, total: f.total })),
});

const probeTrack = (p: Probe): CampaignTrack => ({
  id: PROBE_IDS[p.probe],
  campaign: p.campaign,
  runId: `provider-tracks-${p.campaign}-${p.probe}`,
  date: dayOf(p.campaign),
  tasks: p.eligible,
  rankBy: p.providers.every((x) => x.passRate === 1) ? "medianMs" : "rate",
  scoreLabel: p.providers.every((x) => x.passRate === 1) ? "Median call time" : "Pages returned right",
  scoreNote: p.providers.every((x) => x.passRate === 1) ? `Every provider returned all ${p.eligible} pages right, so this track is ranked by the median time of a call.` : `One call per page, ${p.eligible} pages, no agent. A script checks each response.`,
  intervalNote: NO_INTERVAL,
  cost: { label: "per 1,000 pages", note: "The spend the provider reported, or its list price where it reports none." },
  rows: p.providers.map(probeRow),
  unranked: [],
  notRun: p.leftOut.map((l) => ({ provider: l.provider, reason: l.reason })),
  controls: [],
  gaps: [],
  notes: p.providers.flatMap((x) => Object.entries(x.errors).map(([kind, n]) => `${providerName(x.provider)}: ${n} of ${x.calls} calls failed (${kind}), counted as ${n === 1 ? "a miss" : "misses"}.`)),
});

/* v1 and v2: one results file each. */

/** Limits on what a track's rows can show, from docs/MEASURE-v2.md, docs/METHODOLOGY-v1.md and each run's findings. */
const CAVEATS: Record<string, readonly string[]> = {
  "wb-v2/scrape": ["Most of these tasks ask for a documentation page's heading. Jina Reader ran under a cap of 5,000 tokens a page to fit its free allowance, and it refuses pages over the cap."],
  "wb-v2/crawl": ["The pages returned decide this score. Exact titles were reported separately."],
  "wb-20261017-final/scrape": [
    "Fifty of the 60 pages were on one test site and ten on PyPI. With two sites to resample, the intervals look surer than they are.",
    "Spider refused the test site's domain, which its filter flags as unsafe. OpenCore recorded that as a domain block and not as a measure of how it scrapes sites it accepts.",
  ],
  "wb-20261017-final/map": ["The test site was new, so no provider could have indexed it. Map services returned few or no links for it."],
  "wb-20261017-final/crawl": ["Firecrawl's time includes waiting out the request limit on its free plan."],
};

function resultTracks(r: Results): CampaignTrack[] {
  return r.tracks.map((t) => {
    const idOf = (label: string): string => t.providers.find((p) => p.label === label)?.id ?? label;
    return {
      id: t.id,
      campaign: r.runId,
      runId: r.runId,
      date: r.generatedAt.slice(0, 10),
      tasks: t.tasks,
      rankBy: "rate",
      scoreLabel: "Tasks the agent finished",
      scoreNote: `Every provider ran the same ${t.tasks} tasks once, with at most ${t.limits.calls} ${t.limits.calls === 1 ? "call" : "calls"}, ${t.limits.seconds} seconds and $${t.limits.usd.toFixed(2)} a task.`,
      intervalNote: RESAMPLED,
      cost: { label: "per finished task", note: "API and model spend on every task, failures included, divided by the tasks the agent finished." },
      rows: t.providers.flatMap((p): Row[] => {
        const a = p.agent;
        if (!a) return [];
        return [{
          ...blank,
          provider: p.id,
          rate: a.rate,
          successes: a.successes,
          tasks: a.tasks,
          ci: pair(a.ci),
          tier: t.detected.some((d) => d.provider === p.label) ? "below" : "top",
          costUsd: a.costPerSuccessUsd,
          medianMs: a.medianMs,
          responseRate: p.raw?.rate ?? null,
          // docs/SCOPE-v2.md: String's v2 rows were run on 24 October, after the other providers.
          laterRun: r.runId === "wb-v2" && p.id === "string" ? { campaign: "measure-v2-string", date: "2026-10-24", note: "Run after the other providers, against the same keys frozen on October 19." } : null,
          recommended: p.tuned ? { rate: p.tuned.rate, ci: pair(p.tuned.ci), settings: "the settings its docs recommend" } : null,
        }];
      }),
      unranked: [],
      notRun: [],
      controls: [
        ...(t.controls.none ? [{ name: "Model with no tool", rate: t.controls.none.rate }] : []),
        ...(t.controls.oracle ? [{ name: "Model given the right page", rate: t.controls.oracle.rate }] : []),
      ],
      gaps: t.detected.flatMap((d) => {
        const ci = pair(d.ci);
        return ci ? [{ provider: idOf(d.provider), reference: idOf(d.reference), difference: d.difference, ci }] : [];
      }),
      notes: [...(CAVEATS[`${r.runId}/${t.id}`] ?? [])],
    } satisfies CampaignTrack;
  });
}

const labels = (r: Results): Campaign["providers"] => [...new Map(r.tracks.flatMap((t) => t.providers.map((p) => [p.id, p.label]))).entries()].map(([id, name]) => ({ id, name }));
const span = (tracks: CampaignTrack[]): { from: string; to: string } => {
  const days = tracks.flatMap((t) => [t.date, ...t.rows.flatMap((r) => (r.laterRun ? [r.laterRun.date] : []))]).sort();
  return { from: days[0] ?? "", to: days.at(-1) ?? "" };
};

function campaigns(): Campaign[] {
  const v1 = publishable(v1Raw);
  const v3tracks = [scrapeTrack(), ...v3Tracks.map(taskTrack), ...probes.map(probeTrack)];
  return [
    {
      format: 1,
      id: "v3",
      name: "v3",
      about: [
        "OpenCore ran this campaign. Five tracks give an agent one provider and a task on the live web. Six more call each provider directly, on hosted test pages whose answers are known.",
        "The scrape pages are store listings, package registries, code hosts, forums and social posts, with keys read from each site's own live API. Each provider ran on its default settings, with a second lane for the settings its own docs recommend. Providers the operator held no account or credit for were not run, and each is listed with the reason the run recorded.",
      ],
      ranBy: UPSTREAM,
      model: MODEL,
      ...span(v3tracks),
      providers: v3.providers.map((p) => ({ id: p.id, name: p.name })),
      tracks: v3tracks,
      sources: ["site/src/data/v3.json", "site/src/data/v3-tracks", "site/src/data/provider-tracks", `results/${v3.runId}`],
    },
    {
      format: 1,
      id: "v2",
      name: "v2",
      about: [
        "OpenCore ran this campaign. Most tasks read documentation pages and package registries, and each provider ran on its default settings with the same limits.",
        "The first numbers were wrong because the agent saw only the start of long responses. OpenCore wrote new rules, then measured every stored response again without calling a provider. These are the second set of scores.",
      ],
      ranBy: UPSTREAM,
      model: MODEL,
      ...span(resultTracks(results)),
      providers: labels(results),
      tracks: resultTracks(results),
      sources: ["site/src/data/results.json", "docs/MEASURE-v2.md", "results/campaign-v2"],
    },
    {
      format: 1,
      id: "v1",
      name: "v1",
      about: ["OpenCore's first campaign, on a smaller set of tasks. Later campaigns changed the tasks, so a score that moved between campaigns says nothing about the provider."],
      ranBy: UPSTREAM,
      model: MODEL,
      ...span(resultTracks(v1)),
      providers: labels(v1),
      tracks: resultTracks(v1),
      sources: ["site/src/data/results-v1.json", "results/wb-20261017-final"],
    },
  ];
}

/* Add-on runs: src/data/addons/<name>/addon.json, with each track's report file beside it. */

const addonMeta = z.object({ addsTo: z.string(), campaign: z.string(), date: z.string(), note: z.string(), providers: addonSchema.shape.providers, tracks: z.record(z.string(), z.string()) });

function addonRows(track: string, file: unknown): Omit<Row, "laterRun">[] {
  const kept = ({ laterRun: _, ...row }: Row): Omit<Row, "laterRun"> => row;
  if (track === "scrape") return [kept(laterScrape(rerunSchema.parse(file)))];
  if (typeof file === "object" && file !== null && "probe" in file) return probeSchema.parse(file).providers.map((p) => kept(probeRow(p)));
  return trackSchema.parse(file).providers.filter((p) => p.status === "ranked").map((p) => kept(taskRow(p)));
}

function addons(): [string, Addon][] {
  const root = join(site, "src/data/addons");
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const read = (file: string): unknown => JSON.parse(readFileSync(join(root, d.name, file), "utf8"));
      const { tracks, ...meta } = addonMeta.parse(read("addon.json"));
      return [`addon-${d.name}`, { format: 1, ...meta, tracks: Object.entries(tracks).map(([id, file]) => ({ id, rows: addonRows(id, read(file)) })) }];
    });
}

/* Track definitions, each with a task copied from a frozen file. */

type Task = { id: string; instruction: string; input: string; key: { name: string; value: string }[]; source: string };
const readTasks = (file: string): unknown[] => JSON.parse(readFileSync(join(repo, file), "utf8")) as unknown[];

const v2Task = z.object({ id: z.string(), instruction: z.string(), input: z.record(z.string(), z.unknown()), expected: z.array(z.record(z.string(), z.unknown())), source: z.object({ source: z.string() }) });
function frozenTask(file: string, id: string): Task {
  const t = v2Task.parse(readTasks(file).find((x) => (x as { id?: string }).id === id));
  const key = t.expected.flatMap((e) => {
    const list = (e.urls ?? e.items) as unknown;
    const value = Array.isArray(list) ? list.join("\n") : Array.isArray(e.accept) ? String(e.accept[0]) : String(e.value);
    return [{ name: String(e.name), value }];
  });
  return { id: t.id, instruction: t.instruction, input: String(t.input.url ?? t.input.query ?? t.input.site), key, source: t.source.source.split(" ")[0] ?? "" };
}
const v3Task = z.object({ task: z.object({ id: z.string(), instruction: z.string(), pageUrl: z.string() }), screeningKey: z.array(z.object({ name: z.string(), value: z.unknown() })) });
function v3CoreTask(file: string, id: string): Task {
  const t = v3Task.parse(readTasks(file).find((x) => (x as { task?: { id?: string } }).task?.id === id));
  return { id: t.task.id, instruction: t.task.instruction, input: t.task.pageUrl, key: t.screeningKey.map((k) => ({ name: k.name, value: String(k.value) })), source: "https://api.github.com" };
}

const SCRAPE_FILE = "results/campaign-v3/20261125/core-tasks-repair1.json";
const V2 = "results/wb-v2-corrected/tasks";
const sampleOf = (task: Task, file: string, set: string, question: string, keyText: string, keySource: string) => ({ taskId: task.id, question, instruction: task.instruction, input: task.input, key: task.key, keyText, keySource, set, file });

function trackInfos() {
  const scrape = v3CoreTask(SCRAPE_FILE, "github/chartjs/Chart.js");
  const search = frozenTask(`${V2}/search.json`, "search-fresh-neovim-neovim");
  const map = frozenTask(`${V2}/map.json`, "map-docs-marimo-io-guides-configuration");
  const crawl = frozenTask(`${V2}/crawl.json`, "crawl-docs-deno-com-sandbox");
  const value = (t: Task, name: string): string => t.key.find((k) => k.name === name)?.value ?? "";
  const lines = (t: Task, name: string): number => value(t, name).split("\n").length;
  return [
    { id: "scrape", name: "Scrape", kind: "agent", does: "Read one page and return facts from it.", grading: "Every field must match the key. Text ignores case, punctuation and spacing.", sample: sampleOf(scrape, SCRAPE_FILE, "v3 set", "Read the Chart.js repository page. Return its latest release, license and main language.", ["release", "license", "language"].map((n) => value(scrape, n)).join(", "), "GitHub's API") },
    { id: "search", name: "Search", kind: "agent", does: "Find the right page from a question and return facts from it.", grading: "Every field must match the key. Dates compare by day.", sample: sampleOf(search, `${V2}/search.json`, "v2 set", "Find Neovim's latest stable release. Return the tag and the day it was published.", [value(search, "tag"), value(search, "publishedDate")].join(", "), "GitHub's API") },
    { id: "documents", name: "Documents", kind: "agent", does: "Read a published document, PDFs included, and return facts from it.", grading: "Every field must match the key.", sample: null },
    { id: "map", name: "Map", kind: "agent", does: "List every URL in one section of a site.", grading: "The list needs at least 90% precision and 90% recall against the key.", sample: sampleOf(map, `${V2}/map.json`, "v2 set", "List every documentation page under marimo's configuration guide.", `${lines(map, "urls")} URLs`, "The site's sitemap, checked by a crawl") },
    { id: "crawl", name: "Crawl", kind: "agent", does: "Return every page in one section of a site.", grading: "A script checks the pages returned against the key.", sample: sampleOf(crawl, `${V2}/crawl.json`, "v2 set", "Crawl Deno's sandbox docs. Return each page's URL with its title.", `${lines(crawl, "urls")} pages, ${lines(crawl, "records")} titles`, "The site's sitemap, checked by a crawl") },
    { id: "speed", name: "Speed", kind: "api", does: "Return a hosted page, timed from request to response.", grading: "A response counts only when a script finds the page's known content in it.", sample: null },
    { id: "rendering", name: "JavaScript rendering", kind: "api", does: "Return content that appears only after the page's scripts run.", grading: "A script looks for the rendered value in the response.", sample: null },
    { id: "fidelity", name: "Output fidelity", kind: "api", does: "Keep a page's tables and links and leave out its boilerplate.", grading: "A script checks what the output kept and what it dropped.", sample: null },
    { id: "freshness", name: "Freshness", kind: "api", does: "Return a page's new version right after it changes.", grading: "A script checks which version came back, with the cache on and off.", sample: null },
    { id: "extraction", name: "Extraction", kind: "api", does: "Fill a schema from a clean hosted page.", grading: "Every schema field must match.", sample: null },
    { id: "extraction-hard", name: "Extraction, hard pages", kind: "api", does: "Fill a schema from a page with decoy prices, old specs and units to convert.", grading: "Every schema field must match.", sample: null },
  ];
}

/* Each provider's adapter and settings file in the repository, when there is one. */

const KINDS: Record<string, string> = { "content-api": "Content API", "browser-infra": "Browser infrastructure", "scraping-infra": "Scraping infrastructure", "search-index": "Search index" };
function providerFiles() {
  const kinds = new Map([...publishable(v1Raw).tracks, ...results.tracks].flatMap((t) => t.providers.map((p) => [p.id, p.cohort] as const)));
  const ids = new Set(campaigns().flatMap((c) => c.providers.map((p) => p.id)));
  const at = (path: string): string | null => (existsSync(join(repo, path)) ? path : null);
  return [...ids].sort().map((id) => ({ id, kind: KINDS[kinds.get(id) ?? ""] ?? null, adapter: at(`src/adapters/${id}.ts`), settings: at(`providers/${id}.config.md`) }));
}

/* Write or check. */

const files: [string, unknown][] = [
  ["src/data/tracks.json", trackInfos()],
  ["src/data/providers.json", providerFiles()],
  ...campaigns().map((c): [string, unknown] => [`src/data/campaigns/${c.id}.json`, campaignSchema.parse(c)]),
  ...addons().map(([name, a]): [string, unknown] => [`src/data/campaigns/${name}.json`, addonSchema.parse(a)]),
];

const check = process.argv.includes("--check");
let stale = 0;
for (const [path, data] of files) {
  const text = `${JSON.stringify(data, null, 1)}\n`;
  const full = join(site, path);
  if (check) {
    if (existsSync(full) && readFileSync(full, "utf8") === text) continue;
    stale++;
    process.stderr.write(`${path} does not match its report files. Run: bun run data\n`);
  } else {
    writeFileSync(full, text);
    process.stdout.write(`${path}\n`);
  }
}
if (stale) process.exit(1);
