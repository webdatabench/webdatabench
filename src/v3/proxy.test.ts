import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer, type Socket } from "node:net";
import { startAuthRelay } from "./proxy.ts";

const listen = (s: { listen: (port: number, host: string, cb: () => void) => unknown; address: () => unknown }) =>
  new Promise<number>((resolve) => s.listen(0, "127.0.0.1", () => resolve((s.address() as { port: number }).port)));

test("the relay adds proxy credentials to every CONNECT, so a proxy that answers 401 instead of 407 still tunnels", async () => {
  // The target: echoes what it receives, prefixed.
  const target = createServer((sock) => sock.on("data", (d) => sock.write(`echo:${d.toString()}`)));
  const targetPort = await listen(target);
  // The upstream proxy: refuses a CONNECT without the right credentials with 401, as some proxies do.
  const seen: string[] = [];
  const upstream = createHttpServer();
  upstream.on("connect", (req, client: Socket) => {
    seen.push(String(req.headers["proxy-authorization"] ?? ""));
    if (req.headers["proxy-authorization"] !== `Basic ${Buffer.from("user-1:country=us").toString("base64")}`) {
      client.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    const [host, port] = String(req.url).split(":");
    const out = connect(Number(port), host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      out.pipe(client);
      client.pipe(out);
    });
  });
  const upPort = await listen(upstream);
  const relay = await startAuthRelay({ server: `http://127.0.0.1:${upPort}`, username: "user-1", password: "country=us" });
  const tunnel = (relayServer: string) =>
    new Promise<string>((resolve, reject) => {
      const u = new URL(relayServer);
      const s = connect(Number(u.port), u.hostname, () => s.write(`CONNECT 127.0.0.1:${targetPort} HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\n\r\n`));
      let buf = "";
      s.on("data", (d) => {
        buf += d.toString();
        if (buf.startsWith("HTTP/1.1 200") && buf.includes("\r\n\r\n") && !buf.includes("echo:")) s.write("ping");
        if (buf.includes("echo:ping") || (!buf.startsWith("HTTP/1.1 200") && buf.includes("\r\n\r\n"))) {
          s.end();
          resolve(buf);
        }
      });
      s.on("error", reject);
    });
  try {
    assert.ok(relay.server.startsWith("http://127.0.0.1:"), "loopback only");
    const ok = await tunnel(relay.server);
    assert.match(ok, /^HTTP\/1\.1 200/);
    assert.match(ok, /echo:ping/);
    assert.equal(seen.length, 1);
    const wrong = await startAuthRelay({ server: `http://127.0.0.1:${upPort}`, username: "user-1", password: "bad" });
    assert.match(await tunnel(wrong.server), /^HTTP\/1\.1 502 Bad Gateway\r\nX-Upstream-Status: 401/, "a refused CONNECT reaches the browser as a failed tunnel, never as a tunnel");
    await wrong.close();
  } finally {
    await relay.close();
    upstream.close();
    target.close();
  }
});
