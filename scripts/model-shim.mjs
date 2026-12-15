#!/usr/bin/env node
// A local OpenAI-style /v1/chat/completions endpoint for the harness's agent model, served by the Claude Code CLI.
//
//   MODEL_SHIM_TOKEN=<any secret> node scripts/model-shim.mjs
//
// The harness (src/model/index.ts) posts chat completions with tools to 127.0.0.1:8317 and sends ANTHROPIC_AUTH_TOKEN
// as a bearer token; set it to the same value as MODEL_SHIM_TOKEN. The shim never prints the token.
//
// Backend `claude-cli` (MODEL_SHIM_BACKEND, the only one): each harness conversation is one live, non-interactive
// Claude Code session (`claude -p --input-format stream-json --output-format stream-json`) with the harness's system
// prompt in place of Claude Code's (`--system-prompt`), every built-in tool off (`--tools ""`), no settings, hooks,
// CLAUDE.md or MCP servers of the machine's own (`--setting-sources ""`, `--strict-mcp-config`), thinking off, and
// max output tokens set from the request. The harness's tools reach the model as real tools through a small stdio MCP
// server this script also implements (`--mcp`): when the model calls one, the MCP handler does not run it. It parks
// the call, and the shim answers the harness's pending request with OpenAI `tool_calls`. When the harness's next
// request arrives with that call's result, the parked call is released with it and the same session continues. A
// final assistant message ends the turn with `content`. `temperature` is not sent: Claude Haiku 5.5 rejects it.
//
// It serves its owner's own Claude login to the harness on the same machine and nothing else: it listens on 127.0.0.1
// only, answers only loopback sockets with a loopback Host header and no Origin header (so no web page can reach it),
// requires a bearer token of at least 32 characters, compared in constant time, and accepts only the harness's model,
// the harness's own tools and bounded requests. Each CLI session runs in a new empty temporary directory with every
// built-in tool off and no settings, hooks, plugins, CLAUDE.md or MCP servers except the bridge, so text from a
// scraped page cannot make it read or run anything on the machine.
//
// Settings (environment):
//   MODEL_SHIM_TOKEN          required bearer token, at least 32 characters
//   MODEL_SHIM_BACKEND        claude-cli (default and only)
//   MODEL_SHIM_CLAUDE_CMD     the CLI command, split shell-style; default `claude`. A wrapper followed by `--` works.
//   MODEL_SHIM_PORT           default 8317 (always on 127.0.0.1)
//   MODEL_SHIM_MAX_TOKENS     largest max_tokens accepted, default 4096
//   MODEL_SHIM_MAX_SESSIONS   live conversations at once, default 8
//   MODEL_SHIM_MAX_CALLS      chat completion requests per process, default 20000
//   MODEL_SHIM_TURN_TIMEOUT_MS  longest wait for one model turn, default 180000
//   MODEL_SHIM_IDLE_TIMEOUT_MS  how long a session waits for the harness's next request, default 300000
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const BACKENDS = ['claude-cli'];
/**
 * The one model the harness grades with, and the only tools it offers: v3's `scrape` and `read_more`
 * (src/v3/agent.ts V3_TOOLS), and v2's one tool per track (src/agent/tools.ts neutralTool) with the replay's `read_more`.
 */
export const SHIM_MODEL = 'claude-haiku-5-5';
export const HARNESS_TOOLS = ['scrape', 'read_more', 'search', 'map', 'crawl'];
export const MIN_TOKEN_LENGTH = 32;
export const LOOPBACK_HOST = '127.0.0.1';
export const MCP_SERVER = 'tools';
export const mcpToolName = (name) => `mcp__${MCP_SERVER}__${name}`;
/** The reply a tool call gets on a turn that allows none (tool_choice "none", the harness's forced answer). */
export const NO_TOOLS_REPLY = 'No tool calls are available on this turn. Answer with the evidence you have.';

// ---------- Pure helpers (unit-tested with no network) ----------

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/**
 * Whether a request may be served: from a loopback socket, with a Host of 127.0.0.1, localhost or [::1] on the shim's
 * port, and with no Origin header, which every browser sends on a cross-site request. Null when allowed, else why not.
 */
export function refusal({ remoteAddress, host, origin, port }) {
  if (!LOOPBACK.has(String(remoteAddress))) return 'not a loopback client';
  if (origin !== undefined) return 'browser requests are refused';
  const allowed = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
  if (!allowed.includes(String(host ?? '').toLowerCase())) return 'bad Host header';
  return null;
}

/** The token must be long enough to resist guessing. */
export function checkToken(token) {
  if (!token) throw new Error('MODEL_SHIM_TOKEN is required');
  if (token.length < MIN_TOKEN_LENGTH) throw new Error(`MODEL_SHIM_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`);
  return token;
}

/** Constant-time comparison of an Authorization header with the token. */
export function tokenMatches(header, token) {
  const given = createHash('sha256').update(String(header ?? '').replace(/^Bearer\s+/i, '')).digest();
  const want = createHash('sha256').update(token).digest();
  return timingSafeEqual(given, want);
}

/**
 * Refuses anything but a harness request: the harness's model, only its tools, a known tool_choice and max_tokens
 * within the cap. Null when the request is acceptable, else why not.
 */
export function requestProblem(request, { maxTokens = 4096 } = {}) {
  if (request === null || typeof request !== 'object') return 'the body is not a JSON object';
  if (request.model !== SHIM_MODEL) return `only ${SHIM_MODEL} is served`;
  if (!Array.isArray(request.messages) || request.messages.length === 0) return 'messages are required';
  const maxT = request.max_tokens ?? maxTokens;
  if (!Number.isInteger(maxT) || maxT < 1 || maxT > maxTokens) return `max_tokens must be 1 to ${maxTokens}`;
  for (const t of request.tools ?? []) if (t?.type !== 'function' || !HARNESS_TOOLS.includes(t.function?.name)) return `only the harness's tools are served (${HARNESS_TOOLS.join(', ')})`;
  if (request.tool_choice !== undefined && !['auto', 'none', 'required'].includes(request.tool_choice)) return 'tool_choice must be auto, none or required';
  if (request.stream) return 'streaming is not served';
  return null;
}

/** Splits a command line shell-style: whitespace separates words, single and double quotes group, backslash escapes. */
export function splitCommand(line) {
  const words = [];
  let word = '';
  let quote = null;
  let any = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) word += line[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      any = true;
    } else if (c === '\\' && i + 1 < line.length) {
      word += line[++i];
      any = true;
    } else if (/\s/.test(c)) {
      if (word || any) words.push(word);
      word = '';
      any = false;
    } else {
      word += c;
    }
  }
  if (quote) throw new Error('MODEL_SHIM_CLAUDE_CMD has an unclosed quote');
  if (word || any) words.push(word);
  if (words.length === 0) throw new Error('MODEL_SHIM_CLAUDE_CMD is empty');
  return words;
}

/** A message reduced to what defines the conversation, so a harness echo matches what the shim returned. */
export function canonicalMessage(m) {
  return {
    role: m.role,
    content: typeof m.content === 'string' ? m.content : m.content == null ? null : JSON.stringify(m.content),
    ...(m.tool_calls?.length ? { tool_calls: m.tool_calls.map((t) => ({ id: t.id, name: t.function?.name, arguments: t.function?.arguments })) } : {}),
    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
  };
}
export const conversationHash = (messages) => createHash('sha256').update(JSON.stringify(messages.map(canonicalMessage))).digest('hex');

/** The harness's OpenAI function tools as MCP tool definitions. */
export function mcpTools(tools = []) {
  return tools.filter((t) => t?.type === 'function' && t.function?.name).map((t) => ({ name: t.function.name, description: t.function.description ?? '', inputSchema: t.function.parameters ?? { type: 'object' } }));
}

/**
 * How the first request of a conversation starts a CLI session: the argument list after the command words, the
 * environment additions, the first user message, and the MCP config when tools are offered. Refuses a first request
 * that is anything but system prompt and one user message.
 */
export function sessionPlan(request, { mcpConfigPath = null, script = fileURLToPath(import.meta.url) } = {}) {
  const messages = request.messages ?? [];
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content ?? '').join('\n\n');
  const rest = messages.filter((m) => m.role !== 'system');
  if (rest.length !== 1 || rest[0].role !== 'user' || typeof rest[0].content !== 'string') throw new Error('a new conversation is a system prompt and exactly one user message');
  const tools = mcpTools(request.tools);
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', String(request.model), '--system-prompt', system, '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands'];
  if (tools.length) args.push('--mcp-config', mcpConfigPath ?? '', '--allowedTools', tools.map((t) => mcpToolName(t.name)).join(','));
  const env = {
    CLAUDE_CODE_DISABLE_THINKING: '1',
    MAX_THINKING_TOKENS: '0',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(request.max_tokens ?? 4096),
    CLAUDE_CODE_EFFORT_LEVEL: 'high',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
    CLAUDE_CODE_TOTAL_TOKENS_REMINDER: '0',
    MCP_TOOL_TIMEOUT: '900000',
  };
  const mcpServer = tools.length ? { command: process.execPath, args: [script, '--mcp'] } : null;
  return { args, env, prompt: rest[0].content, tools, mcpServer };
}

/** An OpenAI chat completion for one model turn. */
export function completion({ model, content, toolCall = null, usage }) {
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: content || null, ...(toolCall ? { tool_calls: [toolCall] } : {}) }, finish_reason: toolCall ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion, total_tokens: usage.prompt + usage.completion },
  };
}

/** Prompt and output tokens of one Anthropic API message, cache reads and writes counted as prompt. */
export function usageOf(u) {
  if (!u) return { prompt: 0, completion: 0 };
  return { prompt: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), completion: u.output_tokens ?? 0 };
}

// ---------- The stdio MCP server the CLI spawns (`--mcp`) ----------

async function mcpMain() {
  const { WDB_SHIM_URL: url, WDB_SHIM_SESSION: session, WDB_SHIM_SECRET: secret, WDB_SHIM_TOOLS: toolsJson } = process.env;
  const tools = JSON.parse(toolsJson ?? '[]');
  const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id === undefined) continue; // notifications
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: MCP_SERVER, version: '1' } } });
    else if (msg.method === 'tools/list') send({ jsonrpc: '2.0', id: msg.id, result: { tools } });
    else if (msg.method === 'ping') send({ jsonrpc: '2.0', id: msg.id, result: {} });
    else if (msg.method === 'tools/call') {
      // Parked at the shim until the harness sends this call's result; the handler never runs the tool itself.
      void fetch(`${url}/internal/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session, secret, name: msg.params?.name, arguments: msg.params?.arguments ?? {} }) })
        .then(async (r) => {
          const body = await r.json();
          send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(body.text ?? '') }], isError: Boolean(body.isError) } });
        })
        .catch((e) => send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `tool unavailable: ${e.message}` }], isError: true } }));
    } else send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unknown method ${msg.method}` } });
  }
}

// ---------- The HTTP shim ----------

function shimMain() {
  const backend = process.env.MODEL_SHIM_BACKEND ?? 'claude-cli';
  if (!BACKENDS.includes(backend)) throw new Error(`MODEL_SHIM_BACKEND must be one of ${BACKENDS.join(', ')}`);
  const token = checkToken(process.env.MODEL_SHIM_TOKEN);
  const command = splitCommand(process.env.MODEL_SHIM_CLAUDE_CMD ?? 'claude');
  if (process.env.MODEL_SHIM_HOST !== undefined) throw new Error('MODEL_SHIM_HOST is not supported: the shim listens on 127.0.0.1 only');
  if (process.env.MODEL_SHIM_CWD !== undefined) throw new Error('MODEL_SHIM_CWD is not supported: every session runs in a new empty directory');
  const host = LOOPBACK_HOST;
  const port = Number(process.env.MODEL_SHIM_PORT ?? 8317);
  const maxTokens = Number(process.env.MODEL_SHIM_MAX_TOKENS ?? 4096);
  const maxSessions = Number(process.env.MODEL_SHIM_MAX_SESSIONS ?? 8);
  const maxCalls = Number(process.env.MODEL_SHIM_MAX_CALLS ?? 20_000);
  let calls = 0;
  const turnTimeoutMs = Number(process.env.MODEL_SHIM_TURN_TIMEOUT_MS ?? 180_000);
  const idleTimeoutMs = Number(process.env.MODEL_SHIM_IDLE_TIMEOUT_MS ?? 300_000);
  const scratch = mkdtempSync(join(tmpdir(), 'model-shim-'));
  const log = (event) => process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);

  /** Live sessions by id; parked tool calls by the tool_call id the harness will answer. */
  const sessions = new Map();
  const parkedBy = new Map();


  function endSession(s, why) {
    if (s.ended) return;
    s.ended = true;
    clearTimeout(s.idleTimer);
    sessions.delete(s.id);
    for (const [id, p] of parkedBy) if (p.session === s) {
      parkedBy.delete(id);
      p.release({ text: 'session ended', isError: true });
    }
    if (s.pending) s.pending.fail(502, `session ended: ${why}`);
    try {
      s.child.stdin.end();
    } catch {}
    s.child.kill('SIGTERM');
    setTimeout(() => s.child.exitCode === null && s.child.kill('SIGKILL'), 5000).unref();
    rmSync(s.dir, { recursive: true, force: true });
    rmSync(s.cwd, { recursive: true, force: true });
    log({ session: s.id, end: why, turns: s.turns, ms: Math.round(performance.now() - s.started) });
  }

  /** Hands the model's turn to the harness request that waits for it. */
  function deliver(s, body) {
    const p = s.pending;
    if (!p) return;
    s.pending = null;
    p.ok(body);
    s.turns++;
    clearTimeout(s.idleTimer);
    s.idleTimer = setTimeout(() => endSession(s, 'idle'), idleTimeoutMs);
  }

  function startSession(request) {
    const id = randomUUID();
    const dir = mkdtempSync(join(scratch, 's-'));
    // A new, empty working directory per session, apart from the bridge's config.
    const cwd = mkdtempSync(join(tmpdir(), 'model-shim-cwd-'));
    const secret = randomBytes(24).toString('hex');
    const mcpConfigPath = join(dir, 'mcp.json');
    const plan = sessionPlan(request, { mcpConfigPath });
    if (plan.mcpServer)
      writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: { [MCP_SERVER]: { type: 'stdio', command: plan.mcpServer.command, args: plan.mcpServer.args, env: { WDB_SHIM_URL: `http://${host}:${port}`, WDB_SHIM_SESSION: id, WDB_SHIM_SECRET: secret, WDB_SHIM_TOOLS: JSON.stringify(plan.tools) } } } }), { mode: 0o600 });
    const env = { ...process.env, ...plan.env };
    // The model endpoint's own traffic never goes through the harness's egress proxy, and the shim's token stays here.
    for (const k of ['MODEL_SHIM_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'NODE_USE_ENV_PROXY']) delete env[k];
    const [cmd, ...pre] = command;
    const child = spawn(cmd, [...pre, ...plan.args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const s = { id, dir, cwd, secret, child, model: request.model, toolChoice: request.tool_choice ?? 'auto', pending: null, text: [], seenBlocks: new Set(), lastUsage: null, toolUses: 0, parks: 0, turns: 0, started: performance.now(), ended: false, idleTimer: null, prefixHash: null, waitingUsage: null };
    sessions.set(id, s);
    child.on('error', (e) => endSession(s, `spawn failed: ${e.message}`));
    child.on('exit', (code) => endSession(s, `cli exited ${code}`));
    child.stderr.on('data', () => undefined);
    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === 'assistant' && ev.message) {
        let toolUse = false;
        (ev.message.content ?? []).forEach((b, i) => {
          // The CLI may repeat a message's blocks across events; each block counts once.
          const key = `${ev.message.id ?? ''}:${i}:${JSON.stringify(b)}`;
          if (s.seenBlocks.has(key)) return;
          s.seenBlocks.add(key);
          if (b.type === 'text' && b.text) s.text.push(b.text);
          if (b.type === 'tool_use') toolUse = true;
        });
        if (ev.message.usage) s.lastUsage = ev.message.usage;
        if (toolUse) {
          s.toolUses++;
          s.waitingUsage?.();
        }
      } else if (ev.type === 'result') {
        if (ev.is_error || ev.subtype !== 'success') {
          s.pending?.fail(502, `model error: ${String(ev.result ?? ev.subtype).slice(0, 300)}`);
          s.pending = null;
          endSession(s, 'model error');
          return;
        }
        const content = s.text.length ? s.text.join('\n\n') : String(ev.result ?? '');
        s.text = [];
        // The result lists every API call's usage; the last one is this turn's. Stream events may carry partial counts.
        const iterations = ev.usage?.iterations;
        const usage = Array.isArray(iterations) && iterations.length ? iterations[iterations.length - 1] : s.lastUsage;
        deliver(s, completion({ model: s.model, content, usage: usageOf(usage) }));
        endSession(s, 'answered');
      }
    });
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: plan.prompt }] } })}\n`);
    log({ session: id, start: true, tools: plan.tools.map((t) => t.name) });
    return s;
  }

  async function onToolCall(body, res) {
    const s = sessions.get(body.session);
    if (!s || body.secret !== s.secret) return send(res, 403, { error: 'unknown session' });
    const release = (r) => send(res, 200, r);
    s.parks++;
    if (s.toolChoice === 'none' || !s.pending) {
      // Logged so a run can count how often the model asked for a tool the harness was not waiting for.
      log({ session: s.id, refusedTool: String(body.name), why: s.toolChoice === 'none' ? 'tool_choice none' : 'no pending turn' });
      return release({ text: NO_TOOLS_REPLY, isError: true });
    }
    // The assistant message that carries this tool use (its text and usage) reaches stdout around the same time as the
    // MCP call; wait briefly for it so the turn's content and usage are complete.
    if (s.toolUses < s.parks) await new Promise((r) => {
      s.waitingUsage = r;
      setTimeout(r, 2000).unref();
    });
    s.waitingUsage = null;
    const id = `call_${randomBytes(12).toString('hex')}`;
    const toolCall = { id, type: 'function', function: { name: String(body.name), arguments: JSON.stringify(body.arguments ?? {}) } };
    const content = s.text.join('\n\n');
    s.text = [];
    const body2 = completion({ model: s.model, content, toolCall, usage: usageOf(s.lastUsage) });
    // The harness's next request echoes this assistant message after everything it sent so far.
    s.prefixHash = conversationHash([...s.history, body2.choices[0].message]);
    parkedBy.set(id, { session: s, release });
    deliver(s, body2);
  }

  function send(res, status, body) {
    if (res.writableEnded) return;
    res.writeHead(status, { 'content-type': 'application/json', 'x-model-shim-backend': backend });
    res.end(JSON.stringify(body));
  }

  async function onCompletion(request, res) {
    const messages = request.messages ?? [];
    const last = messages.at(-1);
    let s;
    const wait = () =>
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          s.pending = null;
          resolve();
          send(res, 504, { error: { message: 'model turn timed out' } });
          endSession(s, 'turn timeout');
        }, turnTimeoutMs);
        s.pending = {
          ok: (b) => (clearTimeout(timer), resolve(), send(res, 200, b)),
          fail: (status, message) => (clearTimeout(timer), resolve(), send(res, status, { error: { message } })),
        };
        // The harness gave up on this turn (its deadline): the session ends with it.
        res.on('close', () => {
          if (!res.writableEnded) {
            clearTimeout(timer);
            resolve();
            endSession(s, 'client closed');
          }
        });
      });
    if (last?.role === 'tool') {
      const parked = parkedBy.get(last.tool_call_id);
      if (!parked || parked.session.ended || parked.session.prefixHash !== conversationHash(messages.slice(0, -1))) return send(res, 409, { error: { message: 'no live conversation for this tool result' } });
      parkedBy.delete(last.tool_call_id);
      s = parked.session;
      clearTimeout(s.idleTimer);
      s.toolChoice = request.tool_choice ?? (request.tools?.length ? 'auto' : 'none');
      s.history = messages;
      const p = wait();
      parked.release({ text: typeof last.content === 'string' ? last.content : JSON.stringify(last.content ?? ''), isError: false });
      return p;
    }
    if (messages.some((m) => m.role === 'assistant' || m.role === 'tool')) return send(res, 409, { error: { message: 'no live conversation for this history' } });
    if (sessions.size >= maxSessions) return send(res, 429, { error: { message: `at most ${maxSessions} conversations at once` } });
    try {
      s = startSession(request);
    } catch (e) {
      return send(res, 400, { error: { message: e.message } });
    }
    s.history = messages;
    s.toolChoice = request.tools?.length ? (request.tool_choice ?? 'auto') : 'none';
    return wait();
  }

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const why = refusal({ remoteAddress: req.socket.remoteAddress, host: req.headers.host, origin: req.headers.origin, port });
        if (why) return send(res, 403, { error: { message: why } });
        const url = new URL(req.url ?? '/', 'http://shim');
        if (req.method === 'POST' && url.pathname === '/internal/call') return onToolCall(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'), res);
        if (!tokenMatches(req.headers.authorization, token)) return send(res, 401, { error: { message: 'bad token' } });
        if (req.method === 'GET' && url.pathname === '/v1/models') return send(res, 200, { object: 'list', backend, data: [{ id: SHIM_MODEL, object: 'model' }] });
        if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
          if (++calls > maxCalls) return send(res, 429, { error: { message: `this shim serves at most ${maxCalls} requests per process` } });
          let request;
          try {
            request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            return send(res, 400, { error: { message: 'the body is not JSON' } });
          }
          const problem = requestProblem(request, { maxTokens });
          if (problem) return send(res, 400, { error: { message: problem } });
          return onCompletion(request, res);
        }
        return send(res, 404, { error: { message: 'not found' } });
      })().catch((e) => send(res, 500, { error: { message: String(e?.message ?? e).slice(0, 300) } }));
    });
  });
  const shutdown = () => {
    for (const s of [...sessions.values()]) endSession(s, 'shim stopping');
    rmSync(scratch, { recursive: true, force: true });
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  server.listen(port, host, () => log({ listening: `${host}:${port}`, backend }));
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--mcp')) await mcpMain();
  else shimMain();
}
