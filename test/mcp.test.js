// The MCP server: protocol, tool hints, results, approvals through the agent's
// own window (elicitation), progress, and a real `aas mcp` over stdio.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { McpServer, TOOLS } from '../src/mcp/server.js';
import { agentStore } from './helpers/agent-store.js';

delete process.env.AAS_AGENT_WORKSPACE;
process.env.AAS_NO_OPEN = '1';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const unix = process.platform !== 'win32';

// An in-process client: send() resolves with the answer to that request;
// everything else the server writes (notifications, its own requests) lands in .seen.
function client(engine, { onRequest } = {}) {
  const waiting = new Map();
  const seen = [];
  let server;
  const write = (msg) => {
    if (msg.id != null && waiting.has(msg.id) && !msg.method) { waiting.get(msg.id)(msg); waiting.delete(msg.id); return; }
    seen.push(msg);
    if (msg.method && msg.id != null && onRequest) Promise.resolve(onRequest(msg)).then((result) => server.handle({ jsonrpc: '2.0', id: msg.id, result }));
  };
  server = new McpServer({ engine, write, log: () => {} });
  let n = 0;
  const send = (method, params) => new Promise((resolve) => {
    const id = ++n;
    waiting.set(id, resolve);
    server.handle({ jsonrpc: '2.0', id, method, params });
  });
  const call = async (name, args, meta) => {
    const r = await send('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) });
    return { ...r.result, data: JSON.parse(r.result.content[0].text) };
  };
  return { server, send, call, seen, notify: (method, params) => server.handle({ jsonrpc: '2.0', method, params }) };
}

test('handshake, version negotiation and tool hints', async () => {
  const { engine } = agentStore();
  const c = client(engine);
  const init = await c.send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-agent', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'awesome-app-store');
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  assert.match(init.result.instructions, /AI workspace/);
  assert.equal((await c.send('initialize', { protocolVersion: '2099-01-01' })).result.protocolVersion, '2025-11-25', 'unknown version: answer with the newest');
  assert.equal((await c.send('initialize', { protocolVersion: '2024-11-05' })).result.protocolVersion, '2024-11-05');
  const old = await c.send('tools/list', {});
  assert.equal(old.result.tools[0].title, undefined, '2024-11-05 has no tool titles');

  await c.send('initialize', { protocolVersion: '2025-11-25', capabilities: {} });
  const { tools } = (await c.send('tools/list', {})).result;
  assert.deepEqual(tools.map((t) => t.name), ['find_app', 'list_apps', 'app_tools', 'app_run', 'install_app', 'open_app']);
  const ro = Object.fromEntries(tools.map((t) => [t.name, t.annotations.readOnlyHint]));
  // unattended clients (Codex) only call tools marked read-only without asking
  assert.deepEqual(ro, { find_app: true, list_apps: true, app_tools: true, app_run: false, install_app: false, open_app: false });
  for (const t of tools) assert.equal(t.annotations.destructiveHint ?? false, false, t.name);
  assert.deepEqual((await c.send('ping')).result, {});
  assert.equal((await c.send('resources/list')).error.code, -32601);
  assert.equal((await c.send('tools/call', { name: 'rm_rf', arguments: {} })).error.code, -32602);
  await c.notify('notifications/initialized', {});
  await c.notify('notifications/cancelled', { requestId: 99 });
  assert.equal(c.seen.length, 0, 'notifications get no answer');
  await engine.shutdown();
});

test('tools/call: results the agent can read, errors it can act on', { skip: !unix }, async () => {
  const { ws, engine } = agentStore();
  const c = client(engine);
  await c.send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-agent' } });
  fs.writeFileSync(path.join(ws, 'a.txt'), 'alpha beta');

  const found = await c.call('find_app', { query: 'count words' });
  assert.equal(found.isError, false);
  assert.equal(found.data.apps[0].app, 'test/tool');
  assert.deepEqual(found.structuredContent, found.data);

  const list = await c.call('list_apps', {});
  assert.equal(list.data.workspace, ws);
  assert.deepEqual(list.data.apps.map((a) => a.app).sort(), ['test/tool', 'test/vault']);

  const tools = await c.call('app_tools', { app: 'test/tool', query: 'count' });
  assert.equal(tools.data.verbs[0].name, 'count_words');
  assert.equal(tools.data.verbs[0].input.type, 'object');

  const run = await c.call('app_run', { app: 'test/tool', verb: 'count_words', input: { file: 'a.txt' } });
  assert.equal(run.isError, false, run.content[0].text);
  assert.equal(run.data.output, '2');

  const bad = await c.call('app_run', { app: 'test/tool', verb: 'count_words', input: { file: '/etc/passwd' } });
  assert.equal(bad.isError, true);
  assert.equal(bad.data.code, 'outside');
  const failed = await c.call('app_run', { app: 'test/tool', verb: 'broken' });
  assert.equal(failed.isError, true, 'a verb that ran and failed is an error result');
  assert.match(failed.data.why, /code 3/);
  const missing = await c.call('app_run', { app: 'test/tool' });
  assert.match(missing.data.error, /"verb" is required/);

  const log = engine.agent.activity.recent(5);
  assert.equal(log.find((x) => x.verb === 'count_words').client, 'test-agent');
  await engine.shutdown();
});

test('install_app asks through the agent\'s window, with progress', { skip: !unix }, async () => {
  const { engine } = agentStore({ install: 'ask' });
  const asked = [];
  const c = client(engine, {
    onRequest: (msg) => {
      asked.push(msg);
      return { action: 'accept', content: { allow: true } };
    },
  });
  await c.send('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'Claude Code' } });
  const r = await c.call('install_app', { app: 'test/later' }, { progressToken: 'tok' });
  assert.equal(r.data.status, 'installed', r.content[0].text);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].method, 'elicitation/create');
  assert.match(asked[0].params.message, /Claude Code wants to install Later/);
  assert.equal(asked[0].params.requestedSchema.properties.allow.type, 'boolean');
  const progress = c.seen.filter((m) => m.method === 'notifications/progress');
  assert.ok(progress.some((m) => m.params.progressToken === 'tok' && m.params.message === 'Pretend to install'), JSON.stringify(progress));

  // declining in the agent's window is a no for this request
  engine.library.remove('test/later');
  const c2 = client(engine, { onRequest: () => ({ action: 'decline' }) });
  await c2.send('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'Codex' } });
  assert.equal((await c2.call('install_app', { app: 'test/later' })).data.status, 'denied');
  await engine.shutdown();
});

test('`aas mcp` speaks only JSON-RPC on stdout', { skip: !unix }, async () => {
  const { home, engine } = agentStore();
  await engine.shutdown();
  const p = spawn(process.execPath, [path.join(ROOT, 'src', 'cli', 'aas.js'), 'mcp'], {
    env: { ...process.env, AAS_HOME: path.join(home, 'store'), AAS_CATALOG_DIR: path.join(home, 'catalog') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  const answers = new Map();
  readline.createInterface({ input: p.stdout }).on('line', (l) => {
    lines.push(l);
    const m = JSON.parse(l);           // throws on anything that is not JSON
    answers.get(m.id)?.(m);
  });
  const send = (id, method, params) => new Promise((resolve) => { answers.set(id, resolve); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const init = await send(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stdio-test' } });
  assert.equal(init.result.serverInfo.name, 'awesome-app-store');
  p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const list = await send(2, 'tools/call', { name: 'list_apps', arguments: {} });
  assert.deepEqual(JSON.parse(list.result.content[0].text).apps.map((a) => a.app).sort(), ['test/tool', 'test/vault']);
  p.stdin.write('this is not json\n');
  const run = await send(3, 'tools/call', { name: 'app_run', arguments: { app: 'test/tool', verb: 'info', input: { name: 'x' } } });
  assert.deepEqual(JSON.parse(run.result.content[0].text).output, { a: 1, arg: 'x' });
  p.stdin.end();
  const code = await new Promise((r) => p.on('exit', r));
  assert.equal(code, 0);
  assert.ok(lines.some((l) => /"code":-32700/.test(l)), 'a line that is not JSON gets a parse error');
});

test('every tool has a description and an object input schema', () => {
  for (const t of TOOLS) {
    assert.ok(t.description.length > 40, t.name);
    assert.equal(t.inputSchema.type, 'object', t.name);
  }
});
