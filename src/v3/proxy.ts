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

/**
 * A loopback relay that sends the browser's proxy traffic to an authenticating upstream proxy with its credentials on
 * every request. Chromium sends proxy credentials only after a 407 challenge, and some proxies answer an
 * unauthenticated CONNECT with another status (401), which Chromium treats as a failed tunnel. The relay listens on
 * 127.0.0.1 only, adds `Proxy-Authorization` to each CONNECT and plain HTTP request, and relays bytes unchanged; it
 * never dials a target itself. Close it after the browser.
 */
export async function startAuthRelay(upstream: { readonly server: string; readonly username?: string; readonly password?: string }): Promise<{ readonly server: string; readonly close: () => Promise<void> }> {
  const { createServer, request } = await import("node:http");
  const { connect } = await import("node:net");
  const up = new URL(upstream.server);
  const upPort = Number(up.port || 80);
  const auth = `Basic ${Buffer.from(`${upstream.username ?? ""}:${upstream.password ?? ""}`).toString("base64")}`;
  const server = createServer((req, res) => {
    // Plain HTTP through the proxy: the absolute URL goes upstream with the credentials added.
    const out = request({ host: up.hostname, port: upPort, method: req.method, path: req.url, headers: { ...req.headers, "proxy-authorization": auth } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    out.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(out);
  });
  server.on("connect", (req, client, head) => {
    const target = req.url ?? "";
    const tunnel = connect(upPort, up.hostname, () => {
      tunnel.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${auth}\r\n\r\n`);
    });
    let buffered = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end < 0) return;
      tunnel.off("data", onData);
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(buffered.subarray(0, end).toString("latin1"))?.[1] ?? "502";
      if (status !== "200") {
        // Any refusal reaches the browser as a failed tunnel (the render's own retry handles a transient one); a bare
        // 407 without a challenge header would read to Chromium as an unsupported authentication scheme.
        client.end(`HTTP/1.1 502 Bad Gateway\r\nX-Upstream-Status: ${status}\r\n\r\n`);
        tunnel.destroy();
        return;
      }
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const rest = buffered.subarray(end + 4);
      if (rest.length) client.write(rest);
      if (head.length) tunnel.write(head);
      tunnel.pipe(client);
      client.pipe(tunnel);
    };
    tunnel.on("data", onData);
    const fail = () => {
      client.destroy();
      tunnel.destroy();
    };
    tunnel.on("error", fail);
    client.on("error", fail);
  });
  const sockets = new Set<import("node:net").Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("relay has no port");
  return {
    server: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
