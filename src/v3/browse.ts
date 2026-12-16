// Robots-checked page access for v3 screening: a plain GET that follows redirects by hand, and Chromium renders in which
// every document request, including each redirect hop and any later navigation, is checked before it is sent.
import { chromium, type Browser } from "playwright-core";
import { parseRobots } from "../tasks/io.ts";
import { detectChallenge } from "./match.ts";
import { API_UA, BROWSER_UA, politeFetch, raiseHostGap, waitTurn } from "./sources.ts";
import { collectVisibleTexts } from "./visible.ts";
import { startAuthRelay, type Egress } from "./proxy.ts";

export type Render =
  | {
      readonly kind: "ok"; readonly status: number; readonly elements: readonly string[]; readonly html: string; readonly finalUrl: string;
      /** The rendered page's visible text (`document.body.innerText`): what the correct-page control is given. */
      readonly text: string;
      /** iframe document requests that robots.txt disallowed and that were therefore never sent. */
      readonly blockedSubframes: readonly string[];
    }
  | { readonly kind: "unavailable"; readonly why: string };

const MAX_CRAWL_DELAY_S = 60;

/**
 * One robots.txt fetch per origin. A 4xx means no rules; a network error or 5xx means disallowed. A `Crawl-delay` becomes
 * the host's minimum gap for every later request through the shared gate.
 */
const robotsCache = new Map<string, Promise<(url: string) => boolean>>();
export async function robotsAllows(url: string): Promise<boolean> {
  const origin = new URL(url).origin;
  let checker = robotsCache.get(origin);
  if (!checker) {
    checker = politeFetch(`${origin}/robots.txt`, { ua: API_UA, accept: "text/plain" }).then(
      (r) => {
        if (r.status >= 400 && r.status < 500) return () => true;
        if (r.status !== 200) return () => false;
        const robots = parseRobots(`${origin}/robots.txt`, r.body);
        // A Crawl-delay is honored as the host's request gap; one above a minute is treated as a refusal.
        const delay = robots.getCrawlDelay("web-bench");
        if (delay !== undefined && delay > MAX_CRAWL_DELAY_S) return () => false;
        if (delay !== undefined && delay > 0) raiseHostGap(new URL(origin).host, delay * 1000);
        return (u: string) => robots.isAllowed(u, "web-bench") !== false;
      },
      () => () => false,
    );
    robotsCache.set(origin, checker);
  }
  return (await checker)(url);
}

/**
 * Chromium with site isolation off, so cross-site iframes stay in the page's renderer and its single DevTools Fetch
 * interceptor sees their document requests too. Out-of-process iframes would otherwise be separate targets.
 */
export async function launchBrowser(extraArgs: readonly string[] = [], egress: Egress = { kind: "direct" }): Promise<Browser> {
  const args = ["--disable-site-isolation-trials", "--disable-features=IsolateOrigins,site-per-process", ...extraArgs];
  if (egress.kind === "direct") return chromium.launch({ headless: true, args });
  // A proxy with credentials goes through the loopback relay, which sends them on every request (src/v3/proxy.ts).
  if (egress.browser.username === undefined) return chromium.launch({ headless: true, args, proxy: egress.browser });
  const relay = await startAuthRelay(egress.browser);
  try {
    const browser = await chromium.launch({ headless: true, args, proxy: { server: relay.server, ...(egress.browser.bypass ? { bypass: egress.browser.bypass } : {}) } });
    browser.on("disconnected", () => void relay.close());
    return browser;
  } catch (e) {
    await relay.close();
    throw e;
  }
}

/**
 * Renders a page with every document request paused at the Chrome DevTools Fetch domain until robots.txt allows it and
 * the host's pacing gate (`waitTurn`, which carries any Crawl-delay) gives it a turn. That covers the first URL, each
 * HTTP redirect hop (Chromium pauses the follow-up request again) and any navigation the page starts later, in the main
 * frame and in iframes. Each request claims its turn after robots approval and immediately before it is continued, so
 * slow browser setup or a slow robots check can never let two requests to one host go out closer than its gap.
 * A blocked main-frame request makes the whole render unavailable; a blocked iframe request is simply not sent.
 */
export async function render(browser: Browser, url: string, javaScript: boolean, robots: (url: string) => Promise<boolean> = robotsAllows): Promise<Render> {
  const context = await browser.newContext({ javaScriptEnabled: javaScript, locale: "en-US", timezoneId: "UTC", viewport: { width: 1280, height: 800 }, userAgent: BROWSER_UA });
  const blocked: string[] = [];
  const blockedFrames: string[] = [];
  try {
    // Popups would be new targets outside the interceptor: scripted ones can't be opened, and any other new page is
    // closed and makes the render unavailable.
    await context.addInitScript(() => {
      window.open = () => null;
    });
    const popups: string[] = [];
    const page = await context.newPage();
    context.on("page", (p) => {
      if (p === page) return;
      popups.push(p.url());
      void p.close().catch(() => undefined);
    });
    const cdp = await context.newCDPSession(page);
    const mainFrameId = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;
    cdp.on("Fetch.requestPaused", (event) => {
      void (async () => {
        if (await robots(event.request.url)) {
          await waitTurn(new URL(event.request.url).host);
          await cdp.send("Fetch.continueRequest", { requestId: event.requestId });
        } else {
          if (event.frameId === mainFrameId) blocked.push(event.request.url);
          else blockedFrames.push(event.request.url);
          await cdp.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" });
        }
      })().catch(() => undefined);
    });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }] });
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch((e: unknown) => {
      if (blocked.length > 0) return null;
      throw e;
    });
    if (javaScript && res) {
      await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
      await page.waitForTimeout(1000);
    }
    if (blocked.length > 0) return { kind: "unavailable", why: `robots-disallowed:${blocked[0]}` };
    const status = res?.status() ?? 0;
    const html = await page.content();
    const elements = await page.evaluate(collectVisibleTexts);
    const text = await page.evaluate(() => document.body?.innerText ?? "");
    if (blocked.length > 0) return { kind: "unavailable", why: `robots-disallowed:${blocked[0]}` };
    if (popups.length > 0) return { kind: "unavailable", why: `popup:${popups[0]}` };
    const mitigated = res ? await res.headerValue("cf-mitigated") : null;
    const challenge = detectChallenge({ status, headers: new Headers(mitigated ? { "cf-mitigated": mitigated } : {}), body: html });
    if (challenge.kind === "challenge") return { kind: "unavailable", why: `challenge:${challenge.marker}` };
    if (status >= 400) return { kind: "unavailable", why: `http:${status}` };
    return { kind: "ok", status, elements, html, text, finalUrl: page.url(), blockedSubframes: [...blockedFrames] };
  } catch (e) {
    return { kind: "unavailable", why: e instanceof Error ? e.message.split("\n")[0] ?? "error" : "error" };
  } finally {
    await context.close();
  }
}

/** Plain GET following redirects by hand, checking robots.txt before each hop. */
export async function plainGet(url: string): Promise<{ status: number; headers: Headers; body: string; finalUrl: string } | { robotsDisallowed: string }> {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    if (!(await robotsAllows(current))) return { robotsDisallowed: current };
    const r = await politeFetch(current, { ua: BROWSER_UA, accept: "text/html,application/xhtml+xml", redirect: "manual" });
    const location = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && location) {
      current = new URL(location, current).toString();
      continue;
    }
    return { status: r.status, headers: r.headers, body: r.body, finalUrl: current };
  }
  throw new Error("too many redirects");
}
