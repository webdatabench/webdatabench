// Harness egress through a forward proxy, from the standard environment variables only. When HTTPS_PROXY or
// HTTP_PROXY is set, every request the harness itself makes to a target or key source goes through it: fetch (oracle
// key APIs, robots.txt, the plain GET probe) through Node's built-in env proxy support, which needs
// NODE_USE_ENV_PROXY=1 at startup; `gh api` because it reads the same variables; and the headless browser
// (reference renders and probes) through Playwright's launch `proxy`. NO_PROXY lists hosts that go direct, such as
// the provider's own API and the local model endpoint. With WDB_REQUIRE_PROXY=1 a live command refuses to start
// without a proxy. No host or credential is stored in the repository.
import type { LaunchOptions } from "playwright-core";

export type Egress = { readonly kind: "direct" } | { readonly kind: "proxy"; readonly browser: NonNullable<LaunchOptions["proxy"]> };

/** Reads the proxy settings; refuses a configuration in which fetch would bypass a proxy the browser uses. */
export function egressFromEnv(env: NodeJS.ProcessEnv): Egress {
  const raw = env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy;
  if (!raw) {
    if (env.WDB_REQUIRE_PROXY === "1") throw new Error("WDB_REQUIRE_PROXY=1 but neither HTTPS_PROXY nor HTTP_PROXY is set");
    return { kind: "direct" };
  }
  if (env.NODE_USE_ENV_PROXY !== "1") throw new Error("HTTPS_PROXY or HTTP_PROXY is set but NODE_USE_ENV_PROXY is not 1, so fetch would go direct; set NODE_USE_ENV_PROXY=1");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("the proxy variable is not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`unsupported proxy scheme ${url.protocol}`);
  const bypass = (env.NO_PROXY ?? env.no_proxy ?? "").split(",").map((s) => s.trim()).filter(Boolean).join(",");
  return {
    kind: "proxy",
    browser: {
      server: `${url.protocol}//${url.host}`,
      ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
      ...(bypass ? { bypass } : {}),
    },
  };
}
