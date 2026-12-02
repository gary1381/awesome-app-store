// The agent layer: verb rules, input checks, runs in the workspace, approvals.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateAgent, fillArgs, checkInput, resolveFile, Requests, verbsFor } from '../src/engine/agent.js';
import { sandboxAvailable } from '../src/engine/sandbox.js';
import { Library } from '../src/engine/library.js';
import { agentStore, TOOL_VERBS } from './helpers/agent-store.js';

delete process.env.AAS_AGENT_WORKSPACE;
delete process.env.AAS_HOME;
process.env.AAS_NO_OPEN = '1';
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const unix = process.platform !== 'win32';

test('the catalog verbs file validates, and bad verbs are caught', () => {
  const file = JSON.parse(fs.readFileSync(new URL('../catalog/agent-verbs.json', import.meta.url)));
  for (const [id, a] of Object.entries(file.apps)) assert.deepEqual(validateAgent(a), [], id);
  const bad = validateAgent({
    verbs: [
      { name: 'Bad Name', summary: 'x', safety: 'read-only', args: [] },
      { name: 'ok_name', summary: 'x', safety: 'whatever', exec: '../evil', args: ['{nope}'] },
      { name: 'web', way: 'url', url: 'http://elsewhere', summary: 'x', safety: 'opens-window' },
    ],
  });
  assert.equal(bad.length, 5, bad.join('\n'));
  assert.match(bad.join('\n'), /snake_case/);
  assert.match(bad.join('\n'), /unknown safety/);
  assert.match(bad.join('\n'), /exec must be/);
  assert.match(bad.join('\n'), /\{nope\} is not an input/);
  assert.match(bad.join('\n'), /url must start/);
});

test('arguments: templates, optional parts and encodings', () => {
  const args = ['-L', '{length}', { if: 'symbols', args: ['-s'] }, { if: 'height', args: ['-S', 'res:{height}'] }, '{maybe}', '--', '{url}'];
  assert.deepEqual(fillArgs(args, { length: 20, symbols: false, url: 'https://x' }, {}), ['-L', '20', '--', 'https://x']);
  assert.deepEqual(fillArgs(args, { length: 8, symbols: true, height: 720, url: 'u' }, {}), ['-L', '8', '-s', '-S', 'res:720', '--', 'u']);
  assert.deepEqual(fillArgs(['#r={r|uri}&i={i|base64|uri}'], { r: "A('+/')", i: 'hi?' }, {}), ["#r=A('%2B%2F')&i=aGk%2F"]);
  assert.deepEqual(fillArgs(['--outdir', '{out}'], {}, { out: '/w/run' }), ['--outdir', '/w/run']);
  assert.throws(() => fillArgs(['x={missing}'], {}, {}), /Missing input "missing"/);
});

test('inputs are typed, and files must come from the workspace', () => {
  const ws = tmp('aas-ws-');
  const outside = tmp('aas-out-');
  fs.writeFileSync(path.join(ws, 'a.txt'), 'one two three');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope');
  const ctx = { workspace: ws, folders: [] };
  const verb = {
    input: {
      url: { type: 'string', format: 'uri' }, n: { type: 'integer', minimum: 1, maximum: 10 }, to: { type: 'string', enum: ['pdf', 'txt'] },
      file: { type: 'string', format: 'file' }, flag: { type: 'boolean' }, d: { type: 'integer', default: 4 },
    },
    required: ['url'],
  };
  const v = checkInput(verb, { url: 'https://example.org/v', n: '3', to: 'pdf', file: 'a.txt', flag: 'true' }, ctx);
  assert.deepEqual(v, { url: 'https://example.org/v', n: 3, to: 'pdf', file: fs.realpathSync(path.join(ws, 'a.txt')), flag: true, d: 4 });
  assert.throws(() => checkInput(verb, {}, ctx), /Missing input "url"/);
  assert.throws(() => checkInput(verb, { url: 'https://x', extra: 1 }, ctx), /Unknown input "extra"/);
  assert.throws(() => checkInput(verb, { url: '--exec=touch /tmp/x' }, ctx), /must not start with "-"/);
  assert.throws(() => checkInput(verb, { url: 'file:///etc/passwd' }, ctx), /http\(s\)/);
  assert.throws(() => checkInput(verb, { url: 'https://x', n: 11 }, ctx), /between 1 and 10/);
  assert.throws(() => checkInput(verb, { url: 'https://x', n: 1.5 }, ctx), /integer/);
  assert.throws(() => checkInput(verb, { url: 'https://x', to: 'exe' }, ctx), /one of: pdf, txt/);
  assert.throws(() => resolveFile(path.join(outside, 'secret.txt'), ctx), /only from the AI workspace/);
  assert.throws(() => resolveFile('../' + path.basename(outside) + '/secret.txt', ctx), /only from the AI workspace/);
  if (unix) {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(ws, 'link.txt'));
    assert.throws(() => resolveFile('link.txt', ctx), /only from the AI workspace/, 'a link out of the workspace is not a way out');
  }
  assert.equal(resolveFile(path.join(outside, 'secret.txt'), { workspace: ws, folders: [outside] }), fs.realpathSync(path.join(outside, 'secret.txt')));
});

test('per-OS verb parts, and sensitive apps start off with no generic verbs', () => {
  const cat = { id: 'x/y', agent: { sensitive: true, verbs: [{ name: 'gen', summary: 's', exec: '@launch', args: ['cli', 'gen'], os: { windows: { exec: 'x-cli', args: ['gen'] } }, safety: 'read-only' }] } };
  const app = { id: 'x/y', kind: 'cli', name: 'Y' };
  const settings = { get: () => ({ agent: {} }) };
  const lin = verbsFor(app, cat, settings, 'linux');
  assert.deepEqual(lin.verbs.map((v) => [v.name, v.exec, v.args.join(' '), v.enabled]), [['gen', '@launch', 'cli gen', false]]);
  const win = verbsFor(app, cat, { get: () => ({ agent: { allow: { 'x/y': ['gen'] } } }) }, 'windows');
  assert.deepEqual(win.verbs.map((v) => [v.exec, v.args.join(' '), v.enabled]), [['x-cli', 'gen', true]]);
  const plain = verbsFor(app, { id: 'x/y', agent: { verbs: TOOL_VERBS } }, settings, 'linux');
  assert.deepEqual(plain.verbs.slice(-2).map((v) => v.name), ['help', 'run']);
});

test('verbs run in a new workspace folder and say what came out', { skip: !unix }, async () => {
  const { ws, engine } = agentStore();
  const hub = engine.agent;
  // without bubblewrap (macOS) the generic "run" verb needs the user's opt-in
  if (!sandboxAvailable(engine.tools)) hub.setSettings({ anyCommand: { app: 'test/tool', on: true } });
  fs.writeFileSync(path.join(ws, 'notes.txt'), 'one two three four');

  const count = await hub.run('test/tool', 'count_words', { file: 'notes.txt' }, { client: 'test' });
  assert.equal(count.ok, true, JSON.stringify(count));
  assert.equal(count.output, '4');
  assert.equal(count.folder, undefined, 'a run that writes nothing leaves no folder');

  const copy = await hub.run('test/tool', 'copy_file', { file: path.join(ws, 'notes.txt') });
  assert.equal(copy.ok, true, JSON.stringify(copy));
  assert.equal(copy.files.length, 1);
  assert.equal(copy.files[0].name, 'copy.txt');
  assert.equal(copy.files[0].kind, 'text');
  assert.ok(copy.folder.startsWith(fs.realpathSync(ws)) || copy.folder.startsWith(ws), copy.folder);
  assert.match(path.relative(ws, copy.folder), /^\d{4}-\d\d-\d\d[\\/]\d{6}-copy_file$/);

  const info = await hub.run('test/tool', 'info', { name: 'hi' });
  assert.deepEqual(info.output, { a: 1, arg: 'hi' });

  const broken = await hub.run('test/tool', 'broken', {});
  assert.equal(broken.ok, false);
  assert.match(broken.why, /code 3/);
  assert.match(broken.stderr, /something broke/);

  const slow = await hub.run('test/tool', 'slow', {});
  assert.equal(slow.ok, false);
  assert.match(slow.why, /longer than 1 s/);

  const generic = await hub.run('test/tool', 'run', { args: ['hello', 'world'] });
  assert.equal(generic.output, 'args: hello world');

  await assert.rejects(hub.run('test/tool', 'nope', {}), /has no verb "nope"/);
  await assert.rejects(hub.run('test/later', 'count_words', { file: 'notes.txt' }), /not installed. Call install_app/);

  const log = hub.activity.recent(20);
  assert.equal(log[0].verb, 'run');
  assert.ok(log.some((x) => x.verb === 'count_words' && x.ok && x.client === 'test' && x.input.file.endsWith('notes.txt')));
  await engine.shutdown();
});

test('the sandbox hides everything outside the run folder', { skip: !unix || !sandboxAvailable({ bwrap: fs.existsSync('/usr/bin/bwrap') && '/usr/bin/bwrap' }) }, async () => {
  const { engine } = agentStore();
  const secret = path.join(tmp('aas-secret-'), 'secret.txt');
  fs.writeFileSync(secret, 'do not read');
  // the raw verb passes any argv; the app still sees only its folders
  const r = await engine.agent.run('test/tool', 'run', { args: ['count', secret] });
  assert.equal(r.sandboxed, true);
  assert.equal(r.ok, false, 'the file outside is not there in the sandbox');
  assert.match(r.why, /code 4/);
  await engine.shutdown();
});

test('sensitive verbs are off until the person turns them on, and logs keep no values', { skip: !unix }, async () => {
  const { engine } = agentStore();
  const hub = engine.agent;
  const tools = hub.tools('test/vault');
  assert.equal(tools.sensitive, true);
  assert.deepEqual(tools.verbs.map((v) => [v.name, v.enabled]), [['make_secret', false]], 'no generic help/run on sensitive apps');
  await assert.rejects(hub.run('test/vault', 'make_secret', {}), (err) => err.code === 'off' && /Settings → AI agents/.test(err.message));
  assert.throws(() => hub.setSettings({ allow: { app: 'test/vault', verb: 'not_a_verb', on: true } }), /Unknown verb/);
  hub.setSettings({ allow: { app: 'test/vault', verb: 'make_secret', on: true } });
  const r = await hub.run('test/vault', 'make_secret', {});
  assert.deepEqual(r.output, { a: 1, arg: 'secret' });
  await assert.rejects(hub.open('test/vault', { file: 'x.txt' }), /cannot open files/);
  hub.setSettings({ allow: { app: 'test/vault', verb: 'make_secret', on: false } });
  await assert.rejects(hub.run('test/vault', 'make_secret', {}), /off for agents/);
  hub.setSettings({ enabled: false });
  assert.throws(() => hub.list(), /turned off/);
  await engine.shutdown();
});

test('find_app matches tasks and verbs; tools() searches verbs', { skip: !unix }, () => {
  const { engine } = agentStore();
  const hub = engine.agent;
  assert.equal(hub.find('count the words in my file').apps[0].app, 'test/tool');
  assert.deepEqual(hub.find('passwords').apps.map((a) => a.app), ['test/vault']);
  const later = hub.find('convert photos').apps.find((a) => a.app === 'test/later');
  assert.equal(later.installed, false);
  assert.deepEqual(hub.tools('test/tool', 'json').verbs.map((v) => v.name), ['info']);
  const info = hub.tools('test/tool').verbs.find((v) => v.name === 'info');
  assert.deepEqual(info.input.required, ['name']);
  assert.equal(info.input.properties.url.format, 'uri');
  assert.equal(info.safety, 'read-only');
});

test('approvals: answered in another process, used once, and the install policy holds', async () => {
  const dir = tmp('aas-req-');
  const a = new Requests(dir);
  const b = new Requests(dir);         // the store window's copy
  const r = a.create({ kind: 'install', app: 'x/y', appName: 'Y', client: 'Claude Code' });
  assert.deepEqual(b.pending().map((x) => x.id), [r.id]);
  setTimeout(() => b.answer(r.id, true), 300);
  const done = await a.wait(r.id, 5000);
  assert.equal(done.status, 'allowed');
  assert.equal(b.pending().length, 0);
  assert.throws(() => a.get('../../etc/passwd') ?? a.answer('../x', true), /Unknown request/);

  if (!unix) return;
  const { engine } = agentStore({ install: 'ask' });
  const hub = engine.agent;
  // the agent's own window says no
  const no = await hub.install('test/later', { ask: async () => false });
  assert.equal(no.status, 'denied');
  // nobody answers in time: the agent hears how the person can approve
  const wait = await hub.install('test/later', { waitMs: 600 });
  assert.equal(wait.status, 'waiting-for-user');
  assert.match(wait.note, /aas agent allow/);
  hub.answer(wait.request, true);
  const yes = await hub.install('test/later', {});
  assert.equal(yes.status, 'installed');
  assert.deepEqual(yes.verbs, ['count_words', 'help', 'run']);
  assert.equal((await hub.install('test/later', {})).status, 'installed', 'already installed: no question');
  await assert.rejects(hub.install('someone/else', {}), /only apps from the store's catalog/);
  hub.setSettings({ install: 'off' });
  engine.library.remove('test/later');
  await assert.rejects(hub.install('test/later', {}), /not allowed agents to install/);
  hub.setSettings({ install: 'catalog' });
  const progress = [];
  assert.equal((await hub.install('test/later', { onProgress: (p) => progress.push(p.message) })).status, 'installed');
  assert.deepEqual(progress, ['Pretend to install']);
  await engine.shutdown();
});

test('the library sees writes from another process', () => {
  const file = path.join(tmp('aas-lib-'), 'library.json');
  const a = new Library(file);
  const b = new Library(file);
  a.put({ id: 'x/one', installedAt: 1 });
  b.put({ id: 'x/two', installedAt: 2 });     // b must not drop x/one
  assert.deepEqual(a.all().map((x) => x.id).sort(), ['x/one', 'x/two']);
  b.remove('x/one');
  assert.deepEqual(a.all().map((x) => x.id), ['x/two']);
});
