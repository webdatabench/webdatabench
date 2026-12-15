// scripts/model-shim.mjs: request translation, the loopback and token guards, the harness-only limits, and the live
// session bridge end to end against a fake CLI that speaks the CLI's stream-json and calls the bridge's MCP server.
// No network beyond 127.0.0.1 and no real model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initialMessages, V3_TOOLS } from "../v3/agent.ts";
import { neutralTool } from "../agent/tools.ts";
// @ts-expect-error: a plain .mjs script with no type declarations
import * as shim from "../../scripts/model-shim.mjs";

const SCRIPT = new URL("../../scripts/model-shim.mjs", import.meta.url).pathname;
const TOKEN = "t".repeat(40);
const task = { id: "hn/1", family: "hn", site: "hn", instruction: "Read this page.", pageUrl: "https://news.test/item?id=1", redirectTargets: [], fields: [{ name: "title", kind: "text" }] } as never;
const request = (over: Record<string, unknown> = {}) => ({ model: "claude-haiku-5-5", temperature: 0, max_tokens: 4096, messages: initialMessages(task), tools: V3_TOOLS, tool_choice: "auto", parallel_tool_calls: false, ...over });

test("MODEL_SHIM_CLAUDE_CMD splits shell-style, so a wrapper followed by -- works", () => {
  assert.deepEqual(shim.splitCommand("claude"), ["claude"]);
  assert.deepEqual(shim.splitCommand("  /opt/wrap --profile 'a b' -- "), ["/opt/wrap", "--profile", "a b", "--"]);
  assert.deepEqual(shim.splitCommand(`x "a \\"q\\" b" c\\ d ''`), ["x", 'a "q" b', "c d", ""]);
  assert.throws(() => shim.splitCommand("x 'open"), /unclosed quote/);
  assert.throws(() => shim.splitCommand("   "), /empty/);
});

test("only loopback clients with a loopback Host and no Origin are served", () => {
  const ok = { remoteAddress: "127.0.0.1", host: "127.0.0.1:8317", origin: undefined, port: 8317 };
  assert.equal(shim.refusal(ok), null);
  assert.equal(shim.refusal({ ...ok, remoteAddress: "::1", host: "localhost:8317" }), null);
  assert.equal(shim.refusal({ ...ok, remoteAddress: "::ffff:127.0.0.1", host: "[::1]:8317" }), null);
  assert.match(shim.refusal({ ...ok, remoteAddress: "203.0.113.9" }), /loopback/);
  assert.match(shim.refusal({ ...ok, origin: "https://page.test" }), /browser/);
  assert.match(shim.refusal({ ...ok, origin: "null" }), /browser/);
  assert.match(shim.refusal({ ...ok, host: "attacker.test:8317" }), /Host/);
  assert.match(shim.refusal({ ...ok, host: "127.0.0.1:9999" }), /Host/, "DNS rebinding to another port");
  assert.match(shim.refusal({ ...ok, host: undefined }), /Host/);
});

test("the token is mandatory, at least 32 characters, and compared in constant time", () => {
  assert.throws(() => shim.checkToken(undefined), /required/);
  assert.throws(() => shim.checkToken("short-token"), /at least 32/);
  assert.equal(shim.checkToken(TOKEN), TOKEN);
  assert.equal(shim.tokenMatches(`Bearer ${TOKEN}`, TOKEN), true);
  assert.equal(shim.tokenMatches(`Bearer ${TOKEN}x`, TOKEN), false);
  assert.equal(shim.tokenMatches(undefined, TOKEN), false);
  assert.equal(shim.tokenMatches("Bearer ", TOKEN), false);
});

test("only harness requests are accepted: its model, its own tools, bounded max_tokens", () => {
  assert.equal(shim.requestProblem(request()), null);
  assert.equal(shim.requestProblem(request({ tools: undefined, tool_choice: undefined })), null, "the no-tool control");
  for (const track of ["search", "scrape", "map", "crawl"] as const) assert.equal(shim.requestProblem(request({ tools: [neutralTool(track), V3_TOOLS[1]] })), null, `v2's ${track} tool beside read_more`);
  assert.match(shim.requestProblem(request({ model: "claude-opus-5-5" })), /only claude-haiku-5-5/);
  assert.match(shim.requestProblem(request({ max_tokens: 100_000 })), /max_tokens/);
  assert.match(shim.requestProblem(request({ max_tokens: 8192 }), { maxTokens: 4096 }), /max_tokens/);
  assert.match(shim.requestProblem(request({ tools: [...V3_TOOLS, { type: "function", function: { name: "bash", description: "", parameters: {} } }] })), /harness's tools/);
  assert.match(shim.requestProblem(request({ tool_choice: { type: "function", function: { name: "scrape" } } })), /tool_choice/);
  assert.match(shim.requestProblem(request({ stream: true })), /streaming/);
  assert.match(shim.requestProblem(request({ messages: [] })), /messages/);
});

test("a session runs the harness's system prompt, no built-in tools, no settings or MCP but the bridge, and no temperature", () => {
  const plan = shim.sessionPlan(request(), { mcpConfigPath: "/tmp/x/mcp.json", script: "/s.mjs" });
  const a: string[] = plan.args;
  const after = (flag: string) => a[a.indexOf(flag) + 1];
  assert.equal(after("--system-prompt"), initialMessages(task)[0]?.content);
  assert.equal(after("--model"), "claude-haiku-5-5");
  assert.equal(after("--tools"), "", "every built-in tool off");
  assert.equal(after("--setting-sources"), "", "no user, project or local settings, so no hooks or plugins");
  assert.ok(a.includes("--strict-mcp-config") && a.includes("--disable-slash-commands") && a.includes("--no-session-persistence"));
  assert.equal(after("--mcp-config"), "/tmp/x/mcp.json");
  assert.equal(after("--allowedTools"), "mcp__tools__scrape,mcp__tools__read_more");
  assert.ok(!a.some((x) => /temperature/i.test(x)));
  assert.ok(!a.includes("--append-system-prompt") && !a.includes("--add-dir") && !a.includes("--dangerously-skip-permissions"));
  assert.equal(plan.prompt, initialMessages(task)[1]?.content);
  assert.deepEqual(plan.tools.map((t: { name: string }) => t.name), ["scrape", "read_more"]);
  assert.equal(plan.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "4096");
  assert.equal(plan.env.CLAUDE_CODE_DISABLE_THINKING, "1");
  assert.equal(plan.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, "1");
  // The no-tool control gets no bridge at all.
  const bare = shim.sessionPlan(request({ tools: undefined, tool_choice: undefined }));
  assert.ok(!bare.args.includes("--mcp-config") && !bare.args.includes("--allowedTools"));
  assert.equal(bare.mcpServer, null);
  assert.throws(() => shim.sessionPlan(request({ messages: [...initialMessages(task), { role: "user", content: "more" }] })), /exactly one user message/);
});

test("a harness echo of the shim's tool call hashes to the same conversation", () => {
  const msgs = initialMessages(task);
  const reply = shim.completion({ model: "claude-haiku-5-5", content: "", toolCall: { id: "call_1", type: "function", function: { name: "scrape", arguments: '{"url":"u"}' } }, usage: { prompt: 10, completion: 2 } });
  assert.deepEqual(reply.choices[0].message, { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "scrape", arguments: '{"url":"u"}' } }] });
  assert.equal(reply.choices[0].finish_reason, "tool_calls");
  // src/v3/agent.ts echoes { role, content, tool_calls: [request] } with its own key order.
  const echo = { role: "assistant", content: reply.choices[0].message.content, tool_calls: [{ type: "function", function: { arguments: '{"url":"u"}', name: "scrape" }, id: "call_1" }] };
  assert.equal(shim.conversationHash([...msgs, reply.choices[0].message]), shim.conversationHash([...msgs, echo]));
  assert.notEqual(shim.conversationHash([...msgs, echo]), shim.conversationHash([...msgs, { ...echo, tool_calls: [{ ...echo.tool_calls[0], id: "call_2" }] }]));
  assert.deepEqual(shim.usageOf({ input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 7 }), { prompt: 17, completion: 7 });
});

/** A stand-in for the CLI: reads the first user message, calls the bridge's scrape tool once, answers with its result. */
const FAKE_CLI = `
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
writeFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ args, cwd: process.cwd(), env: { proxy: process.env.HTTPS_PROXY ?? null, token: process.env.MODEL_SHIM_TOKEN ?? null } }));
const cfgPath = args[args.indexOf('--mcp-config') + 1];
const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
const rl = createInterface({ input: process.stdin });
const lines = rl[Symbol.asyncIterator]();
const first = JSON.parse((await lines.next()).value);
const prompt = first.message.content[0].text;
if (!args.includes('--mcp-config')) { out({ type: 'assistant', message: { id: 'm0', content: [{ type: 'text', text: 'no tools: ' + prompt.length }], usage: { input_tokens: 3, output_tokens: 2 } } }); out({ type: 'result', subtype: 'success', is_error: false, result: 'x', usage: { iterations: [{ input_tokens: 3, output_tokens: 2 }] } }); await lines.next(); process.exit(0); }
const server = JSON.parse(readFileSync(cfgPath, 'utf8')).mcpServers.tools;
const mcp = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] });
const replies = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
const rpc = async (id, method, params) => { mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n'); return JSON.parse((await replies.next()).value); };
await rpc(1, 'initialize', { protocolVersion: '2025-06-18' });
const listed = await rpc(2, 'tools/list', {});
out({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'tu1', name: 'mcp__tools__scrape', input: { url: 'https://news.test/item?id=1' } }], usage: { input_tokens: 100, output_tokens: 20 } } });
const called = await rpc(3, 'tools/call', { name: 'scrape', arguments: { url: 'https://news.test/item?id=1' } });
const text = called.result.content[0].text;
out({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: JSON.stringify({ title: text, tools: listed.result.tools.map((t) => t.name) }) }], usage: { input_tokens: 150, output_tokens: 1 } } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'done', usage: { iterations: [{ input_tokens: 100, output_tokens: 20 }, { input_tokens: 150, output_tokens: 9 }] } });
mcp.kill();
await lines.next();
`;

async function startShim(env: Record<string, string>) {
  const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    child.stderr.on("data", (d: Buffer) => (d.toString().includes("listening") ? resolve() : undefined));
    child.on("exit", (code) => reject(new Error(`shim exited ${code}`)));
  });
  return child;
}

test("the bridge parks the model's tool call, answers with tool_calls, and resumes the same session with the harness's result", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "model-shim-test-"));
  const port = 38000 + Math.floor(Math.random() * 1000);
  const fake = join(dir, "fake-cli.mjs");
  await writeFile(fake, FAKE_CLI);
  const shimProc = await startShim({ MODEL_SHIM_TOKEN: TOKEN, MODEL_SHIM_PORT: String(port), MODEL_SHIM_CLAUDE_CMD: `${process.execPath} ${fake}`, FAKE_CLI_LOG: join(dir, "cli.json"), HTTPS_PROXY: "http://proxy.test:1" });
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    const models = await fetch(`http://127.0.0.1:${port}/v1/models`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    assert.equal(models.headers.get("x-model-shim-backend"), "claude-cli");
    assert.equal((await models.json()).backend, "claude-cli");
    assert.equal((await fetch(`http://127.0.0.1:${port}/v1/models`, { headers: { Authorization: "Bearer wrong" } })).status, 401);
    assert.equal((await post(request(), { Origin: "https://page.test" })).status, 403);
    assert.equal((await post(request({ model: "claude-opus-5-5" }))).status, 400);

    const messages: unknown[] = initialMessages(task);
    const first = await (await post(request())).json();
    const call = first.choices[0].message.tool_calls[0];
    assert.equal(call.function.name, "scrape");
    assert.deepEqual(JSON.parse(call.function.arguments), { url: "https://news.test/item?id=1" });
    assert.equal(first.choices[0].message.content, "Looking.");
    assert.deepEqual(first.usage, { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });
    messages.push({ role: "assistant", content: first.choices[0].message.content, tool_calls: [call] });
    // A result for a call the shim never made, or a rewritten history, finds no conversation.
    assert.equal((await post(request({ messages: [...messages, { role: "tool", tool_call_id: "call_other", content: "x" }] }))).status, 409);
    assert.equal((await post(request({ messages: [initialMessages(task)[0], { role: "user", content: "changed" }, messages[2], { role: "tool", tool_call_id: call.id, content: "x" }] }))).status, 409);
    messages.push({ role: "tool", tool_call_id: call.id, content: "Story number 1" });
    const second = await (await post(request({ messages }))).json();
    assert.deepEqual(JSON.parse(second.choices[0].message.content), { title: "Story number 1", tools: ["scrape", "read_more"] });
    assert.equal(second.choices[0].finish_reason, "stop");
    assert.deepEqual(second.usage, { prompt_tokens: 150, completion_tokens: 9, total_tokens: 159 });
    // The CLI ran in an empty temporary directory, without the proxy or the shim's token in its environment.
    const { readFile } = await import("node:fs/promises");
    const log = JSON.parse(await readFile(join(dir, "cli.json"), "utf8"));
    assert.match(log.cwd, /model-shim-cwd-/);
    assert.deepEqual(log.env, { proxy: null, token: null });
    // The no-tool control: no bridge, one turn.
    const bare = await (await post(request({ tools: undefined, tool_choice: undefined }))).json();
    assert.match(bare.choices[0].message.content, /^no tools: /);
  } finally {
    shimProc.kill("SIGTERM");
    await rm(dir, { recursive: true, force: true });
  }
});

test("the shim refuses to start off loopback, with a short token, or with a working directory of the caller's", async () => {
  const run = (env: Record<string, string>) =>
    new Promise<string>((resolve) => {
      const c = spawn(process.execPath, [SCRIPT], { env: { ...process.env, MODEL_SHIM_PORT: "0", ...env }, stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      c.stderr.on("data", (d: Buffer) => {
        err += d.toString();
        if (err.includes("listening")) c.kill();
      });
      c.on("exit", () => resolve(err));
    });
  assert.match(await run({ MODEL_SHIM_TOKEN: "short" }), /at least 32/);
  assert.match(await run({ MODEL_SHIM_TOKEN: TOKEN, MODEL_SHIM_HOST: "0.0.0.0" }), /127\.0\.0\.1 only/);
  assert.match(await run({ MODEL_SHIM_TOKEN: TOKEN, MODEL_SHIM_CWD: "/" }), /new empty directory/);
  assert.match(await run({ MODEL_SHIM_TOKEN: TOKEN, MODEL_SHIM_BACKEND: "bedrock" }), /MODEL_SHIM_BACKEND/);
});
