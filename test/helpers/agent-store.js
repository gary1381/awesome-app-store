// A small store with fake apps that have agent verbs, for tests of the agent
// layer and the MCP server. Nothing is downloaded: the "apps" are shell
// scripts put where the installer would put them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../../src/engine/index.js';
import { writeCatalog } from './catalog.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

const TOOL = `#!/bin/sh
case "$1" in
  count) n=$(wc -w < "$2") || exit 4; echo $n ;;
  copy) cp "$2" "$3/copy.txt"; echo copied ;;
  json) printf '{"a": 1, "arg": "%s"}\\n' "$2" ;;
  fail) echo "something broke" >&2; exit 3 ;;
  sleep) sleep 5 ;;
  *) echo "args: $*" ;;
esac
`;

const recipe = (id) => ({ schema: 1, repo: id, strategy: 'pinned-test', version: '1.0', steps: [{ type: 'find-entry', kind: 'cli' }], launch: { kind: 'cli' } });
const everywhere = (id) => Object.fromEntries(['linux', 'windows', 'mac'].map((o) => [o, { source: 'test', recipe: recipe(id), verified: null }]));

export const TOOL_VERBS = [
  { name: 'count_words', summary: 'Count the words in a text file', exec: '@launch', args: ['count', '{file}'], input: { file: { type: 'string', format: 'file' } }, required: ['file'], output: 'text', safety: 'read-only' },
  { name: 'copy_file', summary: 'Copy a file into a new folder', args: ['copy', '{file}', '{out}'], exec: '@launch', input: { file: { type: 'string', format: 'file' } }, required: ['file'], output: 'files', expect: { files: 1, ext: 'txt' }, safety: 'creates-files' },
  { name: 'info', summary: 'Facts as JSON', exec: '@launch', args: ['json', '{name}'], input: { name: { type: 'string' }, url: { type: 'string', format: 'uri' } }, required: ['name'], output: 'json', safety: 'read-only' },
  { name: 'broken', summary: 'Always fails', exec: '@launch', args: ['fail'], output: 'text', safety: 'read-only' },
  { name: 'slow', summary: 'Takes too long', exec: '@launch', args: ['sleep'], output: 'text', safety: 'read-only', timeoutSec: 1 },
];

export function agentCatalog() {
  return {
    schema: 1, generatedAt: '2026-11-19T00:00:00Z', verification: { linux: null, windows: null, mac: null }, sources: { test: 3 },
    weights: { usage: 0.3, maturity: 0.2, maintenance: 0.2, friendly: 0.15, install: 0.15 },
    apps: [
      { id: 'test/tool', name: 'Word Tool', summary: 'Counts words in text files', tasks: ['files'], kind: 'cli', score: 0.5, platforms: everywhere('test/tool'), agent: { verbs: TOOL_VERBS } },
      {
        id: 'test/vault', name: 'Vault', summary: 'Keeps passwords', tasks: ['passwords'], kind: 'cli', score: 0.5, platforms: everywhere('test/vault'),
        agent: { sensitive: true, why_sensitive: 'test', verbs: [{ name: 'make_secret', summary: 'Make a secret', exec: '@launch', args: ['json', 'secret'], output: 'json', safety: 'read-only' }] },
      },
      { id: 'test/later', name: 'Later', summary: 'Converts photos', tasks: ['photo'], kind: 'cli', score: 0.5, platforms: everywhere('test/later'), agent: { verbs: TOOL_VERBS.slice(0, 1) } },
    ],
  };
}

// Puts a fake CLI app where an install would, plus its library entry.
export function fakeInstall(engine, id, name) {
  const ap = engine.paths.app(id);
  for (const d of [ap.pkg, ap.home, ap.bin, ap.data]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(ap.pkg, 'tool'), TOOL, { mode: 0o755 });
  const [owner, repo] = id.split('/');
  return engine.library.put({
    id, owner, repo, name, kind: 'cli', version: '1.0', curated: true, strategy: 'pinned-test',
    launch: { kind: 'cli', command: ['pkg/tool'], commands: ['pkg/tool'] }, verified: { ok: true }, installedAt: Date.now(),
  });
}

export function agentStore({ install = 'ask' } = {}) {
  const home = tmp('aas-agent-');
  const ws = path.join(home, 'ws');
  fs.mkdirSync(ws);
  const catalogDir = writeCatalog(path.join(home, 'catalog'), agentCatalog());
  const engine = new Engine({ root: path.join(home, 'store'), catalogDir });
  engine.settings.set({ agent: { workspace: ws, install } });
  fakeInstall(engine, 'test/tool', 'Word Tool');
  fakeInstall(engine, 'test/vault', 'Vault');
  // installs in tests: no download, just the fake app
  engine.installCurated = async (id) => {
    await new Promise((r) => setTimeout(r, 20));
    engine.emit('event', { channel: 'job', appId: id, type: 'step', index: 0, total: 1, text: 'Pretend to install' });
    return fakeInstall(engine, id, engine.curatedStore.get(id).name);
  };
  return { home, ws, engine };
}
