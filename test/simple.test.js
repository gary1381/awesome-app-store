// Simple mode's engine side: the signed curated catalog, pinned installs,
// mirrors, the "what do you want to do?" matcher, plain error codes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Engine, errorCode } from '../src/engine/index.js';
import { Curated, matchQuery, shownHere, osKey } from '../src/engine/curated.js';
import { currentPlatform } from '../src/engine/platform.js';
import { validateRecipe } from '../src/engine/recipe.js';
import { mirrorUrl } from '../src/engine/installer.js';
import { writeCatalog, sampleCatalog } from './helpers/catalog.js';

// the fake recipes are for this computer's OS
const HERE_OS = osKey(currentPlatform());

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const TASKS = JSON.parse(fs.readFileSync(new URL('../catalog/tasks.json', import.meta.url))).tasks;

test('a catalog is used only when its signature verifies', () => {
  const good = writeCatalog(tmp('aas-cat-'), sampleCatalog());
  const c = new Curated({ cacheDir: tmp('aas-cache-'), catalogDir: good });
  assert.equal(c.load()?.apps.length, sampleCatalog().apps.length);
  assert.equal(c.source, 'bundled');

  const bad = writeCatalog(tmp('aas-cat-'), sampleCatalog(), { tamper: true });
  const c2 = new Curated({ cacheDir: tmp('aas-cache-'), catalogDir: bad });
  assert.equal(c2.load(), null);
  assert.match(c2.error, /signature/);
});

test('simple mode shows only apps this computer can install', () => {
  const cat = sampleCatalog();
  const byId = Object.fromEntries(cat.apps.map((a) => [a.id, a]));
  assert.equal(shownHere(cat, byId['keepassxreboot/keepassxc'], 'linux'), true);
  assert.equal(shownHere(cat, byId['app/winonly'], 'linux'), false);
  assert.equal(shownHere(cat, byId['app/winonly'], 'windows'), true, 'not checked yet: pinned apps still show');
  const skipped = structuredClone(byId['keepassxreboot/keepassxc']);
  skipped.platforms.linux.verified = null;
  assert.equal(shownHere(cat, skipped, 'linux'), true, 'skipped in a capped run is not a failure');
  const failed = structuredClone(byId['keepassxreboot/keepassxc']);
  failed.platforms.linux.verified = { ok: false };
  assert.equal(shownHere(cat, failed, 'linux'), false, 'a failed verification hides it');
});

test('"what do you want to do?" finds tasks and apps in Chinese and English', () => {
  const apps = sampleCatalog().apps;
  const pw = matchQuery('我想管理密码', TASKS, apps);
  assert.equal(pw.tasks[0], 'passwords');
  assert.equal(pw.apps[0], 'keepassxreboot/keepassxc');
  assert.equal(matchQuery('下载B站视频', TASKS, apps).tasks[0], 'video-download');
  assert.equal(matchQuery('把 PDF 转成 Word', TASKS, apps).tasks[0], 'pdf');
  assert.equal(matchQuery('edit my photos', TASKS, apps).tasks[0], 'photo');
  assert.deepEqual(matchQuery('manage my passwords', TASKS, apps).apps, ['keepassxreboot/keepassxc'], '"my" must not match "Army"');
  assert.deepEqual(matchQuery('', TASKS, apps), { tasks: [], apps: [] });
});

test('pinned recipes: any https host, but only with a sha256 and paths inside the app', () => {
  const r = (steps) => ({ schema: 1, repo: 'app/x', strategy: 'pinned-scoop', steps, launch: { kind: 'gui' } });
  const dl = { type: 'download', url: 'https://download.kde.org/x.zip', file: 'x.zip', sha256: 'b'.repeat(64) };
  assert.deepEqual(validateRecipe(r([dl, { type: 'find-entry', entry: 'x/x.exe' }]), { pinned: true }), []);
  assert.match(validateRecipe(r([{ ...dl, sha256: undefined }]), { pinned: true }).join(), /sha256/);
  assert.match(validateRecipe(r([dl]), { pinned: false }).join(), /only from GitHub/);
  assert.match(validateRecipe(r([dl, { type: 'find-entry', entry: '../../bin/sh' }]), { pinned: true }).join(), /inside the app folder/);
  assert.equal(mirrorUrl('https://m.example.cn/aas/', 'https://github.com/o/r/releases/download/v1/a.zip'), 'https://m.example.cn/aas/github.com/o/r/releases/download/v1/a.zip');
});

test('plain error codes', () => {
  assert.equal(errorCode(new Error('fetch failed')), 'network');
  assert.equal(errorCode(Object.assign(new Error('x'), { code: 'ENOSPC' })), 'disk');
  assert.equal(errorCode(new Error('Checksum mismatch for a.zip')), 'checksum');
  assert.equal(errorCode(new Error('Cancelled')), 'cancelled');
  assert.equal(errorCode(new Error('something odd')), 'unknown');
});

// A curated app whose pinned recipe downloads from a non-GitHub host, through a
// mirror that is down: the install falls back to the original host and checks the hash.
test('installs a curated app, skips a broken mirror, updates, rates, reports', { skip: process.platform === 'win32' && 'the fake program is a shell script' }, async (t) => {
  const work = tmp('aas-cur-');
  const stage = path.join(work, 'stage', 'tool-1.0');
  fs.mkdirSync(stage, { recursive: true });
  fs.writeFileSync(path.join(stage, 'tool'), '#!/bin/sh\necho "tool 1.0"\n', { mode: 0o755 });
  const tgz = path.join(work, 'tool.tar.gz');
  execFileSync('tar', ['-czf', tgz, '-C', path.join(work, 'stage'), 'tool-1.0']);
  const bytes = fs.readFileSync(tgz);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const url = 'https://downloads.example.org/tool/tool.tar.gz';
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => { seen.push(u); return u === url ? new Response(bytes) : new Response('no', { status: 404 }); };
  t.after(() => { globalThis.fetch = realFetch; });

  const cat = sampleCatalog();
  const app = (sha256) => ({
    id: 'app/tool', name: 'Tool', summary: 'A tool', tasks: ['system'], kind: 'cli', license: 'MIT', usage: 'low', score: 0.1,
    platforms: { [HERE_OS]: { source: 'test', verified: { ok: true }, recipe: { schema: 1, repo: 'app/tool', strategy: 'pinned-test', version: '1.0', steps: [
      { type: 'download', url, file: 'tool.tar.gz', sha256, size: bytes.length },
      { type: 'extract', file: 'tool.tar.gz' },
      { type: 'find-entry', entry: 'tool-1.0/tool', kind: 'cli' },
    ], launch: { kind: 'cli' } } } },
  });
  cat.apps.push(app(sha), { ...app('c'.repeat(64)), id: 'app/badtool' });
  cat.apps.at(-1).platforms[HERE_OS].recipe.repo = 'app/badtool';
  const engine = new Engine({ root: tmp('aas-home-'), catalogDir: writeCatalog(tmp('aas-cat-'), cat) });
  await engine.setSettings({ mirrors: ['https://mirror.example.cn/aas'] });

  const installed = await engine.installCurated('app/tool');
  assert.equal(installed.curated, true);
  assert.equal(installed.verified.ok, true);
  assert.equal(seen[0], 'https://mirror.example.cn/aas/downloads.example.org/tool/tool.tar.gz', 'mirror tried first');
  assert.equal(seen[1], url, 'then the original host');
  assert.equal(engine.curated().apps.find((a) => a.id === 'app/tool').installed, true);

  assert.deepEqual((await engine.updateAll()).find((r) => r.id === 'app/tool'), { id: 'app/tool', status: 'current' });
  assert.equal(engine.rate('app/tool', 'good').rating, 'good');
  const report = await engine.report('app/tool');
  assert.ok(!report.includes(os.homedir()), 'no home path in the report');
  assert.match(report, /app: app\/tool 1\.0/);

  const events = [];
  engine.on('event', (e) => e.channel === 'job' && events.push(e));
  await assert.rejects(engine.installCurated('app/badtool'), (err) => err.code === 'checksum');
  assert.equal(events.filter((e) => e.type === 'error').at(-1).code, 'checksum');
  assert.equal(engine.library.get('app/badtool'), null, 'nothing left behind');

  assert.deepEqual(engine.exportList().apps, ['app/tool']);
  await assert.rejects(engine.installList({ apps: ['not a repo'] }), /not an app list/);
  await engine.shutdown();
});
