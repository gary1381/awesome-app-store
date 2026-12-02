// The download mirror (tools/mirror): serves only catalog files, keeps them only
// after the sha256 matched, and the app installs through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { Engine } from '../src/engine/index.js';
import { keyFor } from '../tools/mirror/lib.js';
import { createMirror } from '../tools/mirror/server.js';
import { prefetch } from '../tools/mirror/prefetch.js';
import { writeCatalog, sampleCatalog } from './helpers/catalog.js';
import { osKey } from '../src/engine/curated.js';
import { currentPlatform } from '../src/engine/platform.js';

// the fake recipes are for this computer's OS
const HERE_OS = osKey(currentPlatform());

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const GOOD = 'https://downloads.example.org/tool/tool.tar.gz';
const BAD = 'https://downloads.example.org/tool/changed.tar.gz';

function toolTarball() {
  const work = tmp('aas-mtool-');
  fs.mkdirSync(path.join(work, 'tool-1.0'));
  fs.writeFileSync(path.join(work, 'tool-1.0', 'tool'), '#!/bin/sh\necho "tool 1.0"\n', { mode: 0o755 });
  execFileSync('tar', ['-czf', path.join(work, 't.tgz'), '-C', work, 'tool-1.0']);
  return fs.readFileSync(path.join(work, 't.tgz'));
}

function catalogWith(bytes) {
  const cat = sampleCatalog();
  const app = (id, url, sha256) => ({
    id, name: id, summary: 'A tool', tasks: ['system'], kind: 'cli', license: 'MIT', usage: 'low', score: 0.1,
    platforms: { [HERE_OS]: { source: 'test', verified: { ok: true }, recipe: { schema: 1, repo: id, strategy: 'pinned-test', version: '1.0', steps: [
      { type: 'download', url, file: 'tool.tar.gz', sha256, size: bytes.length },
      { type: 'extract', file: 'tool.tar.gz' },
      { type: 'find-entry', entry: 'tool-1.0/tool', kind: 'cli' },
    ], launch: { kind: 'cli' } } } },
  });
  cat.apps.push(app('app/tool', GOOD, sha(bytes)), app('app/changed', BAD, sha(bytes)));
  return writeCatalog(tmp('aas-mcat-'), cat);
}

// Origin: the right bytes for GOOD, different bytes for BAD (a re-uploaded release).
function origin(bytes) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === GOOD) return new Response(bytes);
    if (url === BAD) return new Response(Buffer.concat([bytes, Buffer.from('x')]));
    return new Response('no', { status: 404 });
  };
  return { calls, fetchImpl };
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

test('mirror paths cannot leave the tree', () => {
  assert.equal(keyFor('https://github.com/o/r/releases/download/v1/a.zip'), 'github.com/o/r/releases/download/v1/a.zip');
  assert.equal(keyFor('http://github.com/a.zip'), null, 'https only');
  assert.equal(keyFor('https://h.org/a/../../etc/passwd'), 'h.org/etc/passwd', 'URL parsing already removes ..');
  assert.equal(keyFor('https://h.org/a/%2e%2e/b'), 'h.org/b');
  assert.equal(keyFor('https://h.org/a%5C..%5Cb'), null, 'no backslashes');
  assert.equal(keyFor('https://h.org/a.zip?x=1'), null, 'no query strings');
});

test('mirror serves catalog files only, caches after the sha256 matched', async (t) => {
  const bytes = toolTarball();
  const { calls, fetchImpl } = origin(bytes);
  const cache = tmp('aas-mcache-');
  const server = createMirror({ catalogDir: catalogWith(bytes), cacheDir: cache, prefix: '/aas', fetchImpl, reloadMs: 0 });
  const base = (await listen(server)) + '/aas';
  t.after(() => server.close());

  const first = await fetch(`${base}/downloads.example.org/tool/tool.tar.gz`);
  assert.equal(first.status, 200);
  assert.equal(sha(Buffer.from(await first.arrayBuffer())), sha(bytes));
  const again = await fetch(`${base}/downloads.example.org/tool/tool.tar.gz`);
  assert.equal(sha(Buffer.from(await again.arrayBuffer())), sha(bytes));
  assert.equal(calls.filter((u) => u === GOOD).length, 1, 'second request came from the cache');

  assert.equal((await fetch(`${base}/downloads.example.org/other.zip`)).status, 404, 'not in the catalog');
  assert.equal((await fetch(`${base}/github.com/some/repo/archive/main.zip`)).status, 404, 'not an open proxy');

  // The origin now serves different bytes: the client never gets a complete file, nothing is kept.
  const bad = await fetch(`${base}/downloads.example.org/tool/changed.tar.gz`).then(async (r) => (r.ok ? Buffer.from(await r.arrayBuffer()) : r.status)).catch(() => 'broken');
  assert.ok(bad === 'broken' || bad === 502 || sha(bad) !== sha(bytes), `bad file was passed on: ${bad}`);
  assert.equal(fs.existsSync(path.join(cache, 'downloads.example.org', 'tool', 'changed.tar.gz')), false);
  assert.deepEqual(await (await fetch(base.replace('/aas', '') + '/healthz')).json(), { ok: true, generatedAt: '2026-11-19T00:00:00Z', files: 6 });
});

test('prefetch fills a static mirror and skips what is already there', async () => {
  const bytes = toolTarball();
  const { calls, fetchImpl } = origin(bytes);
  const out = tmp('aas-mpre-');
  const quiet = () => {};
  const r1 = await prefetch({ catalog: catalogWith(bytes), out, jobs: 2, fetchImpl, log: quiet });
  assert.equal(r1.fetched, 1);
  assert.equal(r1.failed.length, 5, 'the changed file and the 4 sample files the stub origin does not have');
  assert.ok(fs.existsSync(path.join(out, 'downloads.example.org', 'tool', 'tool.tar.gz')));
  const before = calls.length;
  const r2 = await prefetch({ catalog: catalogWith(bytes), out, jobs: 1, fetchImpl, log: quiet });
  assert.equal(r2.cached, 1);
  assert.equal(calls.filter((u) => u === GOOD).length, 1, 'not downloaded again');
  assert.ok(calls.length > before);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')).cached, 1);
});

test('the app installs a curated app through the mirror without touching the origin', { skip: process.platform === 'win32' && 'the fake program is a shell script' }, async (t) => {
  const bytes = toolTarball();
  const { fetchImpl } = origin(bytes);
  const catDir = catalogWith(bytes);
  const server = createMirror({ catalogDir: catDir, cacheDir: tmp('aas-mcache-'), fetchImpl, reloadMs: 0 });
  const base = await listen(server);
  t.after(() => server.close());

  const realFetch = globalThis.fetch;
  const direct = [];
  globalThis.fetch = (u, o) => (String(u).startsWith(base) ? realFetch(u, o) : (direct.push(String(u)), Promise.resolve(new Response('blocked', { status: 403 }))));
  t.after(() => { globalThis.fetch = realFetch; });

  const engine = new Engine({ root: tmp('aas-mhome-'), catalogDir: catDir });
  await engine.setSettings({ mirrors: [base] });
  const app = await engine.installCurated('app/tool');
  assert.equal(app.verified.ok, true);
  assert.deepEqual(direct.filter((u) => u.includes('example.org')), [], 'the origin was never asked by the app');
  await engine.shutdown();
});
