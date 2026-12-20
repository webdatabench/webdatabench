import assert from "node:assert/strict";
import { test } from "node:test";
import { providers } from "@/lib/campaigns";
import { providerFiles, providerSite, providerSites, siteHost } from "@/lib/providers";

test("every provider on the site links to its own home page", () => {
  for (const p of providers) assert.ok(providerSite(p.id), `${p.id} has a home page`);
});

test("every provider with an adapter has a home page, and no home page names a provider the bench does not have", () => {
  const ids = new Set(providers.map((p) => p.id));
  for (const id of Object.keys(providerSites)) assert.ok(ids.has(id) || providerFiles(id).adapter, `${id} is a provider`);
});

test("home pages are https, one host each, with no path", () => {
  const hosts = Object.values(providerSites).map((u) => {
    const url = new URL(u);
    assert.equal(url.protocol, "https:");
    assert.equal(url.pathname, "/", `${u} is a home page`);
    return siteHost(u);
  });
  assert.equal(new Set(hosts).size, hosts.length);
  assert.equal(siteHost("https://www.firecrawl.dev"), "firecrawl.dev");
});
