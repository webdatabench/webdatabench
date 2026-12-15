// Draws the social cards in public/og/ from the campaign files: one for the home page, one for the latest campaign and
// one per track. Usage, from the repository root: node site/scripts/og.mjs   (uses the root's playwright-core)
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const site = fileURLToPath(new URL("../", import.meta.url));
const read = (p) => readFileSync(join(site, p));
const json = (p) => JSON.parse(read(p).toString());
const font = (file) => `url(data:font/woff2;base64,${read(`app/fonts/${file}`).toString("base64")})`;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

const files = readdirSync(join(site, "src/data/campaigns")).filter((f) => f.endsWith(".json")).map((f) => json(`src/data/campaigns/${f}`));
const latest = files.filter((c) => !c.addsTo).sort((a, b) => b.from.localeCompare(a.from))[0];
const tracks = json("src/data/tracks.json");
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const boxes = (text) => `<div class="boxes">${text.split(", ").map((w) => `<span>${[...w].map((c) => `<b>${c === " " ? "" : esc(c)}</b>`).join("")}</span>`).join("")}</div>`;

const sample = (id) => tracks.find((t) => t.id === id)?.sample;
const cards = {
  home: { title: "Web data APIs, graded on whether the agent finished the task", key: sample("scrape").keyText, foot: "Same agent, same frozen tasks, a script checks every answer" },
  campaign: { title: `Campaign ${latest.name}`, key: latest.tracks.length + " tracks", foot: `${day(latest.from)} to ${day(latest.to)}. Run by ${latest.ranBy.name}` },
  ...Object.fromEntries(latest.tracks.map((t) => {
    const info = tracks.find((x) => x.id === t.id);
    return [t.id, { title: info?.name ?? t.id, key: info?.sample?.keyText ?? `${t.tasks} ${t.cost.label === "per 1,000 pages" ? "pages" : "tasks"}`, foot: info?.does ?? "" }];
  })),
};

const page = (c) => `<!doctype html><style>
@font-face{font-family:T;src:${font("atkinson-hyperlegible-next-latin.woff2")};font-weight:200 800}
@font-face{font-family:M;src:${font("atkinson-hyperlegible-mono-latin.woff2")};font-weight:200 800}
*{box-sizing:border-box;margin:0}body{width:1200px;height:630px;background:#fdfefd;color:#18211d;font:30px/1.35 T;padding:64px 72px 56px;display:grid;grid-template-rows:auto 1fr auto;position:relative}
.mark{display:flex;gap:16px;align-items:center;font-weight:700;font-size:34px}
h1{font-size:${c.title.length > 30 ? 68 : 112}px;line-height:1.04;letter-spacing:-.025em;max-width:17em;align-self:center;text-wrap:balance}
.foot{border-top:3px solid #0a6b4f;padding-top:26px;display:grid;gap:20px}
.boxes{display:flex;gap:16px}.boxes span{display:flex}.boxes b{font:700 30px/1 M;width:38px;height:56px;display:grid;place-items:center;background:#eef7f2;border:2px solid #4e9d82;margin-left:-2px}
.t{position:absolute;left:0;width:34px;height:15px;background:#18211d}
</style><i class="t" style="top:78px"></i><i class="t" style="top:300px"></i><i class="t" style="bottom:126px"></i>
<div class="mark"><svg width="72" height="34" viewBox="0 0 34 16"><ellipse cx="5.5" cy="8" rx="4.2" ry="6.2" fill="none" stroke="#0a6b4f" stroke-width="1.6"/><ellipse cx="17" cy="8" rx="5" ry="7" fill="#18211d"/><ellipse cx="28.5" cy="8" rx="4.2" ry="6.2" fill="none" stroke="#0a6b4f" stroke-width="1.6"/></svg>Web Data Bench</div>
<h1>${esc(c.title)}</h1><div class="foot">${boxes(c.key)}<div>${esc(c.foot)}</div></div>`;

const browser = await chromium.launch();
const tab = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const [name, card] of Object.entries(cards)) {
  await tab.setContent(page(card));
  await tab.evaluate(() => document.fonts.ready);
  await tab.screenshot({ path: join(site, `public/og/${name}.png`) });
  console.log(`site/public/og/${name}.png`);
}
await browser.close();
