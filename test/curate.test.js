// Offline tests for the curation pipeline (tools/curate): node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateRecipe } from '../src/engine/recipe.js';
import { validateAgent } from '../src/engine/agent.js';
import { joinRecords } from '../tools/curate/lib/join.js';
import { failedGate, scoreParts, totalScore, makeScalers, logScaler, recency, installPart, usageTier, WEIGHTS } from '../tools/curate/lib/score.js';
import { scoopRecipe, caskRecipe, fileFromUrl, recipeFingerprint, systemPlatform, githubRecipes } from '../tools/curate/lib/recipes.js';
import { loadTasks, makeMapper } from '../tools/curate/lib/tasks.js';
import { selectApps } from '../tools/curate/lib/select.js';
import { applyResults, rescore, carryVerification } from '../tools/curate/lib/catalog.js';
import { githubOf, homepageKey, isChinese } from '../tools/curate/lib/text.js';
import { predictAssets } from '../tools/curate/lib/github.js';
import { verifyOrder } from '../tools/curate/verify.js';
import { loadVerbs } from '../tools/curate/build.js';
import { loadSigningKey, signBytes, verifyCatalog, signCatalogFile } from '../tools/curate/sign.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'curate', name), 'utf8'));
const NOW = Date.parse('2026-11-19T00:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 86_400_000).toISOString();

// --- join ----------------------------------------------------------------------

test('join: GitHub repo first, then homepage, then name', () => {
  const groups = joinRecords([
    { source: 'flathub', appId: 'org.example.Paint', name: 'Paint Example', homepage: 'https://paint.example.org/', github: 'example/paint' },
    { source: 'homebrew', token: 'paint-example', name: 'Paint Example', homepage: 'https://www.paint.example.org', github: null, installs: 10 },
    { source: 'scoop', bucket: 'extras', token: 'paint', name: 'Paint Example', homepage: 'https://other.example.net/', github: 'Example/Paint'.toLowerCase(), gui: true },
    { source: 'awesome', list: 'x/awesome', github: 'example/paint', name: 'Paint' },
    { source: 'homebrew', token: 'notes', name: 'Notes', homepage: 'https://notes-one.example.com/', github: null, installs: 5 },
    { source: 'scoop', bucket: 'extras', token: 'notes', name: 'Notes', homepage: 'https://notes-two.example.net/', github: null, gui: true },
  ]);
  const paint = groups.find((g) => g.github === 'example/paint');
  assert.equal(paint.records.length, 4);
  assert.equal(paint.flathub.appId, 'org.example.Paint');
  assert.equal(paint.casks[0].token, 'paint-example');           // joined by homepage (www. and / ignored)
  // two different "Notes" on different domains stay apart
  assert.equal(groups.filter((g) => g.records.some((r) => r.name === 'Notes')).length, 2);
});

test('join: never two Flathub apps or two GitHub repos in one app', () => {
  const groups = joinRecords([
    { source: 'flathub', appId: 'org.kde.a', name: 'A', homepage: 'https://kde.org/', github: null },
    { source: 'flathub', appId: 'org.kde.b', name: 'B', homepage: 'https://kde.org/', github: null },
    { source: 'homebrew', token: 'x', name: 'Same', homepage: 'https://same.example.org/x', github: 'one/x', installs: 1 },
    { source: 'homebrew', token: 'y', name: 'Same', homepage: 'https://same.example.org/x', github: 'two/x', installs: 1 },
  ]);
  assert.equal(groups.length, 4);
});

test('join keys: GitHub repos and homepages', () => {
  assert.equal(githubOf('https://github.com/KDE/krita/releases/download/v1/x.zip'), 'kde/krita');
  assert.equal(githubOf('https://github.com/flathub/org.kde.krita'), null);   // a packaging repo, not the app
  assert.equal(githubOf('https://example.org'), null);
  assert.equal(homepageKey('https://www.Krita.org/en/'), 'krita.org');
  assert.equal(homepageKey('https://github.com/'), null);
  assert.equal(homepageKey('https://apps.kde.org/kdenlive/'), 'apps.kde.org/kdenlive');
});

// --- gates ---------------------------------------------------------------------

const baseApp = (over = {}) => ({
  id: 'example/paint', kind: 'gui', license: 'GPL-3.0', flathubFree: true, eol: false,
  signals: { archived: false, lastRelease: daysAgo(30), flathubInstalls: 1000, brewInstalls30d: 100, githubDownloads: 5000, repologyRepos: 20 },
  platforms: { linux: { verified: null } }, since: daysAgo(3000), pushedAt: daysAgo(3), screenshots: ['https://x/1.png'],
  summary_zh_source: 'flathub',
  ...over,
});

test('gates: license, archived, release within 2 years, a pinned recipe', () => {
  assert.equal(failedGate(baseApp(), NOW), null);
  assert.equal(failedGate(baseApp({ license: null }), NOW).gate, 'license');
  assert.equal(failedGate(baseApp({ flathubFree: false }), NOW).gate, 'license');      // Flathub "not free" wins over GitHub
  assert.equal(failedGate(baseApp({ signals: { ...baseApp().signals, archived: true } }), NOW).gate, 'archived');
  assert.equal(failedGate(baseApp({ eol: true }), NOW).gate, 'archived');
  assert.equal(failedGate(baseApp({ signals: { ...baseApp().signals, lastRelease: daysAgo(800) } }), NOW).gate, 'release');
  assert.equal(failedGate(baseApp({ signals: { ...baseApp().signals, lastRelease: null } }), NOW).gate, 'release');   // unknown = fail
  assert.equal(failedGate(baseApp({ platforms: {} }), NOW).gate, 'recipe');
  assert.equal(failedGate(baseApp({ platforms: { linux: { verified: { ok: false } } } }), NOW).gate, 'recipe');
  assert.equal(failedGate(baseApp({ platforms: { linux: { verified: { ok: false } }, mac: { verified: null } } }), NOW), null);
});

// --- score ---------------------------------------------------------------------

test('score: weights, log scaling, recency, install part', () => {
  assert.equal(Object.values(WEIGHTS).reduce((a, b) => a + b, 0).toFixed(6), '1.000000');
  const s = logScaler([10, 100, 1000, 10000, 100000]);
  assert.equal(s(0), 0);
  assert.ok(s(100) > s(10) && s(100) < 1);
  assert.equal(s(1e9), 1);
  assert.equal(recency(daysAgo(10), 90, 730, NOW), 1);
  assert.equal(recency(daysAgo(800), 90, 730, NOW), 0);
  assert.ok(Math.abs(recency(daysAgo(410), 90, 730, NOW) - 0.5) < 0.01);
  assert.equal(installPart({}), 0);
  assert.equal(installPart({ linux: { verified: null } }), 0.5);
  assert.equal(installPart({ linux: { verified: { ok: false } }, mac: { verified: null } }), 0.5);
  assert.equal(installPart({ linux: { verified: { ok: true } } }), 1);
  assert.equal(usageTier({ flathubInstalls: 50_000 }), 'very-high');
  assert.equal(usageTier({ brewInstalls30d: 2_000, githubDownloads: 10 }), 'high');
  assert.equal(usageTier({ githubDownloads: 25_000 }), 'medium');
  assert.equal(usageTier({}), 'low');
});

test('score: a popular, maintained, three-OS app beats a quiet one', () => {
  const big = baseApp({ platforms: { linux: { verified: null }, windows: { verified: null }, mac: { verified: null } } });
  const small = baseApp({
    signals: { archived: false, lastRelease: daysAgo(600), flathubInstalls: 10, brewInstalls30d: 0, githubDownloads: 0, repologyRepos: 1 },
    since: daysAgo(200), pushedAt: daysAgo(300), screenshots: [], summary_zh_source: 'draft',
  });
  const sc = makeScalers([big, small]);
  const pb = scoreParts(big, sc, NOW), ps = scoreParts(small, sc, NOW);
  for (const k of Object.keys(WEIGHTS)) assert.ok(pb[k] >= 0 && pb[k] <= 1, k);
  assert.ok(totalScore(pb) > totalScore(ps));
  assert.equal(pb.install, 0.5);
  assert.ok(pb.friendly > ps.friendly);
});

// --- recipes -------------------------------------------------------------------

test('Scoop: portable zip → download (sha256) + extract + exact entry', () => {
  const r = scoopRecipe({ manifest: fixture('scoop-portable.json') }, 'example/paint');
  assert.equal(r.ok, true, r.reason);
  const rec = r.platform.recipe;
  assert.deepEqual(validateRecipe(rec, { pinned: true }), []);
  assert.equal(rec.strategy, 'pinned-scoop');
  assert.equal(rec.version, '1.4.2');
  assert.deepEqual(rec.steps.map((s) => s.type), ['download', 'extract', 'find-entry']);
  assert.equal(rec.steps[0].url, 'https://download.example.org/paint/1.4.2/paint-x64-1.4.2.zip');
  assert.equal(rec.steps[0].sha256, '4f7a1c3b9e2d8a6f0b5c7d9e1a3b5c7d9e1f3a5b7c9d1e3f5a7b9c1d3e5f7a9b');
  assert.equal(rec.steps[0].file, 'paint-x64-1.4.2.zip');
  assert.equal(rec.steps[2].entry, 'paint-x64-1.4.2/bin/paint.exe');
  assert.equal(rec.steps[2].kind, 'gui');
  assert.equal(rec.launch.kind, 'gui');
  assert.equal(r.platform.source, 'scoop');
});

test('Scoop: installers and 7z renames are refused; a bare exe is placed as is', () => {
  const bad = scoopRecipe({ manifest: fixture('scoop-installer.json') }, 'app/setup');
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /installer/);
  const exe = scoopRecipe({ manifest: fixture('scoop-bare-exe.json') }, 'example/tool');
  assert.equal(exe.ok, true, exe.reason);
  assert.deepEqual(validateRecipe(exe.platform.recipe, { pinned: true }), []);
  assert.deepEqual(exe.platform.recipe.steps.map((s) => s.type), ['download', 'place-binary', 'find-entry']);
  assert.equal(exe.platform.recipe.steps[0].sha256, '2'.repeat(64));      // "sha256:" prefix dropped
  assert.equal(exe.kind, 'cli');                                         // no shortcut: a command-line tool
  const sevenZip = scoopRecipe({ manifest: { version: '1', url: 'https://x.example.org/a.7z', hash: 'a'.repeat(64), shortcuts: [['a.exe', 'A']] } }, 'app/a');
  assert.equal(sevenZip.ok, false);
});

test('Homebrew: dmg → dmg-copy, zip → extract + .app entry, no_check refused', () => {
  const d = caskRecipe({ cask: fixture('cask-dmg.json') }, 'app/paint-example');
  assert.equal(d.ok, true, d.reason);
  assert.deepEqual(validateRecipe(d.platform.recipe, { pinned: true }), []);
  assert.deepEqual(d.platform.recipe.steps.map((s) => s.type), ['download', 'dmg-copy', 'find-entry']);
  assert.equal(d.platform.recipe.steps[2].entry, 'Paint Example.app');
  assert.equal(d.platform.recipe.version, '1.4.2');
  assert.equal(d.platform.arch, 'arm64');                  // Intel build sits in a macOS-named variation
  assert.equal(d.platform.recipe.strategy, 'pinned-homebrew');
  const z = caskRecipe({ cask: fixture('cask-zip.json') }, 'example/tiler');
  assert.equal(z.ok, true, z.reason);
  assert.deepEqual(z.platform.recipe.steps.map((s) => s.type), ['download', 'extract', 'find-entry']);
  assert.equal(z.platform.recipe.steps[2].entry, 'Tiler.app');
  assert.equal(z.platform.arch, 'universal');
  const n = caskRecipe({ cask: fixture('cask-nocheck.json') }, 'app/nightly');
  assert.equal(n.ok, false);
  assert.match(n.reason, /no_check/);
  assert.equal(caskRecipe({ cask: { ...fixture('cask-dmg.json'), artifacts: [{ pkg: ['x.pkg'] }, { app: ['A.app'] }] } }, 'app/x').ok, false);
});

test('file names come from the URL path, never with a folder in them', () => {
  assert.equal(fileFromUrl('https://sourceforge.net/projects/x/files/x-1.0.zip/download'), 'x-1.0.zip');
  assert.equal(fileFromUrl('https://example.org/a%20b.zip?x=1'), 'a b.zip');
  assert.equal(fileFromUrl('https://example.org/download'), null);
});

test('release files predict per-OS recipes only when GitHub gives a digest', () => {
  const sig = { repo: 'example/paint', assets: [
    { name: 'Paint-1.0-x86_64.AppImage', size: 1, digest: 'sha256:' + 'a'.repeat(64) },
    { name: 'Paint-1.0-win64-setup.exe', size: 1, digest: 'sha256:' + 'b'.repeat(64) },
    { name: 'Paint-1.0-arm64.dmg', size: 1, digest: null },
  ] };
  const p = predictAssets(sig);
  assert.equal(p.linux.name, 'Paint-1.0-x86_64.AppImage');
  assert.equal(p.windows, null);          // an installer
  assert.equal(p.mac, null);              // no digest
  assert.equal(p.gui, true);
});

// --- tasks and selection --------------------------------------------------------------

test('tasks: Flathub categories first, then keywords', () => {
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'curate', 'data', 'overrides.json'), 'utf8')).taskRules;
  const map = makeMapper(loadTasks(), rules);
  // a "YouTube Music" player is not a video downloader; a programming language is not "Learn"
  assert.ok(!map({ name: 'YTMDesktop', summary: 'A desktop app for YouTube Music', categories: [] }).includes('video-download'));
  assert.ok(map({ name: 'Parabolic', summary: 'Download web video and audio', categories: [] }).includes('video-download'));
  assert.ok(!map({ name: 'Erlang', summary: 'Erlang/OTP programming language', categories: [] }).includes('study'));
  assert.deepEqual(map({ name: 'Krita', summary: 'Digital painting', categories: ['Graphics', '2DGraphics', 'RasterGraphics'] }), ['draw']);   // painting, not photos
  assert.deepEqual(map({ name: 'GIMP', summary: 'Create images and edit photographs', categories: ['Graphics', '2DGraphics', 'RasterGraphics'] }).sort(), ['draw', 'photo']);
  assert.equal(map({ name: 'KeePassXC', summary: 'Cross-platform password manager', categories: ['Utility', 'Security'] })[0], 'passwords');
  assert.equal(map({ name: 'Firefox', summary: 'Fast, private web browser', categories: ['Network', 'WebBrowser'] })[0], 'browser');
  assert.deepEqual(map({ name: 'Zzz', summary: 'nothing to see', categories: [] }), []);
  assert.ok(map({ name: 'X', summary: 'a b c', categories: ['Utility', 'Game', 'Emulator'] }).length <= 3);
});

test('selection: caps per task, a minimum per task, forced apps', () => {
  const mk = (id, score, tasks, forced = false) => ({ id, score, tasks, forced });
  const pool = [
    ...Array.from({ length: 20 }, (_, i) => mk(`p/${i}`, 0.9 - i * 0.01, ['photo'])),
    mk('d/0', 0.5, ['draw', 'photo']), mk('d/1', 0.1, ['draw']), mk('d/2', 0.05, ['draw']),
    mk('yt/dlp', 0.2, ['video-download'], true),
  ].sort((a, b) => b.score - a.score);
  const { chosen, count } = selectApps(pool, ['photo', 'draw', 'video-download'], { perTask: 12, minPerTask: 3, maxApps: 200, minScore: 0.3 });
  assert.equal(count.get('photo'), 12);
  assert.equal(count.get('draw'), 3);              // filled to the minimum below minScore
  assert.ok(chosen.some((c) => c.app.id === 'yt/dlp'));
  const d0 = chosen.find((c) => c.app.id === 'd/0');
  assert.deepEqual(d0.tasks, ['draw']);            // photo was full
});

test('verify order: the best of every task first', () => {
  const apps = [
    { id: 'a', score: 0.9, tasks: ['photo'], platforms: { linux: {} } },
    { id: 'b', score: 0.8, tasks: ['photo'], platforms: { linux: {} } },
    { id: 'c', score: 0.3, tasks: ['draw'], platforms: { linux: {} } },
    { id: 'd', score: 0.95, tasks: ['draw'], platforms: { windows: {} } },
  ];
  assert.deepEqual(verifyOrder(apps, 'linux').map((a) => a.id), ['a', 'c', 'b']);
});

test('verification results apply only to the recipe they checked, then rescore', () => {
  const rec = { schema: 1, repo: 'example/paint', strategy: 'pinned-github', steps: [{ type: 'download', url: 'https://x/a', file: 'a', sha256: 'a'.repeat(64) }], launch: { kind: 'gui' } };
  const cat = { verification: { linux: null, windows: null, mac: null }, apps: [
    { id: 'example/paint', score: 0, scoreParts: { usage: 1, maturity: 1, maintenance: 1, friendly: 1, install: 0.5 }, platforms: { linux: { recipe: rec, verified: null } } },
  ] };
  applyResults(cat, { os: 'linux', at: '2026-11-19T00:00:00Z', results: { 'example/paint': { fingerprint: 'b'.repeat(64), verified: { ok: true } } } });
  assert.equal(cat.apps[0].platforms.linux.verified, null);         // a different download: ignored
  applyResults(cat, { os: 'linux', at: '2026-11-19T00:00:00Z', results: { 'example/paint': { fingerprint: recipeFingerprint(rec), verified: { ok: true, at: 'x', check: 'c', output: '' } } } });
  rescore(cat);
  assert.equal(cat.apps[0].platforms.linux.verified.ok, true);
  assert.equal(cat.verification.linux, '2026-11-19T00:00:00Z');
  assert.equal(cat.apps[0].scoreParts.install, 1);
  assert.equal(cat.apps[0].score, 1);
  const fresh = [{ id: 'example/paint', platforms: { linux: { recipe: rec, verified: null } } }];
  assert.equal(carryVerification(fresh, cat), 1);
  assert.equal(fresh[0].platforms.linux.verified.ok, true);
});

test('verify: a partial run records results but leaves verification.<os> unset', () => {
  const rec = { schema: 1, repo: 'example/paint', strategy: 'pinned-github', steps: [{ type: 'download', url: 'https://x/a', file: 'a', sha256: 'a'.repeat(64) }], launch: { kind: 'gui' } };
  const cat = { verification: { linux: null, windows: null, mac: null }, apps: [{ id: 'example/paint', platforms: { linux: { recipe: rec, verified: null } } }] };
  const res = { os: 'linux', at: '2026-11-19T00:00:00Z', complete: false, results: { 'example/paint': { fingerprint: recipeFingerprint(rec), verified: { ok: true } } } };
  applyResults(cat, res);
  assert.equal(cat.apps[0].platforms.linux.verified.ok, true);
  assert.equal(cat.verification.linux, null);
  applyResults(cat, res, { markChecked: true });
  assert.equal(cat.verification.linux, '2026-11-19T00:00:00Z');
});

test('verify: an older release replaces a build too new for glibc, and the next build keeps it', () => {
  const dl = (v, h) => ({ schema: 1, repo: 'example/vault', strategy: 'pinned-github', version: v, steps: [{ type: 'download', url: `https://x/${v}`, file: `v-${v}.AppImage`, sha256: h.repeat(64) }, { type: 'appimage-unpack', file: `v-${v}.AppImage` }], launch: { kind: 'gui' } });
  const newest = dl('2.8.0', 'a'), older = dl('2.7.12', 'b'), newer = dl('2.8.1', 'c');
  const cat = { verification: {}, apps: [{ id: 'example/vault', score: 0, scoreParts: { usage: 0, maturity: 0, maintenance: 0, friendly: 0, install: 0.5 }, platforms: { linux: { source: 'github-release', recipe: newest, verified: null } } }] };
  const replacement = { source: 'github-release', recipe: older, verified: { ok: true, at: 'x', check: 'ldd', output: '' }, heldBack: { version: '2.8.0', fingerprint: recipeFingerprint(newest), why: 'This build needs GLIBC_2.38' } };
  applyResults(cat, { os: 'linux', at: 't', results: { 'example/vault': { fingerprint: recipeFingerprint(newest), verified: { ok: false, output: 'This build needs GLIBC_2.38' }, replacement } } });
  rescore(cat);
  assert.equal(cat.apps[0].platforms.linux.recipe.version, '2.7.12');
  assert.equal(cat.apps[0].scoreParts.install, 1);
  // tonight's build makes 2.8.0 again: the held-back 2.7.12 stays
  const same = [{ id: 'example/vault', platforms: { linux: { source: 'github-release', recipe: newest, verified: null } } }];
  carryVerification(same, cat);
  assert.equal(same[0].platforms.linux.recipe.version, '2.7.12');
  assert.equal(same[0].platforms.linux.heldBack.version, '2.8.0');
  // upstream ships 2.8.1: it goes in, unverified, for the next run to judge
  const moved = [{ id: 'example/vault', platforms: { linux: { source: 'github-release', recipe: newer, verified: null } } }];
  carryVerification(moved, cat);
  assert.equal(moved[0].platforms.linux.recipe.version, '2.8.1');
  assert.equal(moved[0].platforms.linux.verified, null);
});

test('system recipes: link an installed program; paths only where given', () => {
  const lin = systemPlatform('app/libreoffice', { names: ['soffice', 'libreoffice'], label: 'LibreOffice', kind: 'gui' });
  const win = systemPlatform('app/libreoffice', { names: ['soffice'], label: 'LibreOffice', kind: 'gui', paths: ['C:\\Program Files\\LibreOffice\\program\\soffice.exe'] });
  assert.equal(lin.source, 'system');
  assert.equal(lin.recipe.strategy, 'pinned-system');
  assert.equal(lin.recipe.version, 'system');
  assert.deepEqual(validateRecipe(lin.recipe, { pinned: true }), []);
  assert.deepEqual(validateRecipe(win.recipe, { pinned: true }), []);
  assert.equal('paths' in lin.recipe.steps[0], false);
  assert.notEqual(recipeFingerprint(lin.recipe), recipeFingerprint(win.recipe));
  assert.notEqual(recipeFingerprint(lin.recipe), '');
});

test('a web app (release-web) gets the same recipe on every OS', async () => {
  const facts = {
    owner: 'gchq', repo: 'CyberChef', id: 'gchq/cyberchef', info: { language: 'JavaScript', topics: ['encoding'] }, manifests: {}, files: [],
    releases: [{ tag: 'v10.19.4', prerelease: false, assets: [{ name: 'CyberChef_v10.19.4.zip', size: 1, url: 'https://github.com/gchq/CyberChef/releases/download/v10.19.4/CyberChef_v10.19.4.zip', digest: 'sha256:' + 'd'.repeat(64) }] }],
  };
  const r = await githubRecipes(facts, 'gchq/cyberchef', { gh: null, tools: {}, kind: 'static' });
  assert.ok(r.linux.ok, r.linux.reason);
  assert.equal(r.linux.platform.recipe.launch.kind, 'static');
  assert.deepEqual(r.windows.platform.recipe, r.linux.platform.recipe);
  assert.deepEqual(r.mac.platform.recipe, r.linux.platform.recipe);
});

test('agent verbs: catalog/agent-verbs.json passes validateAgent', () => {
  const v = loadVerbs(path.join(ROOT, 'catalog', 'agent-verbs.json'));
  assert.ok(Object.keys(v.apps).length >= 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curate-verbs-'));
  const bad = path.join(dir, 'verbs.json');
  fs.writeFileSync(bad, JSON.stringify({ schema: 1, apps: { 'x/y': { verbs: [{ name: 'Bad Name', summary: '', safety: 'yolo' }] } } }));
  assert.throws(() => loadVerbs(bad), /x\/y: verb 1/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Chinese detection', () => {
  assert.equal(isChinese('自由开源的数字绘画软件', 'Digital painting'), true);
  assert.equal(isChinese('Digital painting', 'Digital painting'), false);
  assert.equal(isChinese('VLC 播放器 media player for everything', ''), false);
});

// --- signature -----------------------------------------------------------------

test('signature: sign and verify round trip; any change breaks it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curate-sign-'));
  const keyFile = path.join(dir, 'k', 'catalog-ed25519.pem');
  const pubFile = path.join(dir, 'pub.pem');
  const key = loadSigningKey({ keyFile, pubFile, env: {} });
  if (process.platform !== 'win32') assert.equal((fs.statSync(keyFile).mode & 0o777).toString(8), '600');
  const bytes = Buffer.from('{"schema":1,"apps":[]}\n');
  const sig = signBytes(bytes, key);
  const pub = fs.readFileSync(pubFile, 'utf8');
  assert.equal(verifyCatalog(bytes, sig, pub), true);
  assert.equal(verifyCatalog(Buffer.from('{"schema":1,"apps":[1]}\n'), sig, pub), false);
  assert.equal(verifyCatalog(bytes, 'bm90IGEgc2lnbmF0dXJl', pub), false);
  // the same key again, and a file signed on disk
  const cat = path.join(dir, 'curated.json');
  fs.writeFileSync(cat, bytes);
  signCatalogFile(cat, { keyFile, pubFile, env: {} });
  assert.equal(verifyCatalog(fs.readFileSync(cat), fs.readFileSync(cat + '.sig', 'utf8'), pub), true);
  // a CI run without the secret refuses to invent a key
  assert.throws(() => loadSigningKey({ keyFile: path.join(dir, 'none.pem'), pubFile: path.join(dir, 'p2.pem'), env: { CI: 'true' } }), /CATALOG_SIGNING_KEY/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('signature: the offline backup key signs too, and the app accepts either key', async () => {
  const { readPublicKeys, verifySignature } = await import('../src/engine/curated.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curate-backup-'));
  const keyFile = path.join(dir, 'main.pem');
  const pubFile = path.join(dir, 'catalog-key.pub.pem');
  const backupPubFile = path.join(dir, 'catalog-key-backup.pub.pem');
  loadSigningKey({ keyFile, pubFile, backupPubFile, env: {} });
  const backup = crypto.generateKeyPairSync('ed25519');
  const backupPem = backup.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const bytes = Buffer.from('{"schema":1,"apps":[]}\n');
  // without its public half committed, the backup key is refused
  assert.throws(() => loadSigningKey({ keyFile, pubFile, backupPubFile, env: { CATALOG_SIGNING_KEY: backupPem } }), /does not match/);
  fs.writeFileSync(backupPubFile, backup.publicKey.export({ type: 'spki', format: 'pem' }));
  const sig = signBytes(bytes, loadSigningKey({ keyFile, pubFile, backupPubFile, env: { CATALOG_SIGNING_KEY: backupPem } }));
  const keys = readPublicKeys(dir);
  assert.equal(keys.length, 2);
  assert.equal(verifySignature(bytes, sig, keys), true);
  assert.equal(verifySignature(bytes, sig, keys[0]), false, 'the main key alone does not verify a backup signature');
  // a stranger's key is still refused
  const other = crypto.generateKeyPairSync('ed25519');
  assert.equal(verifySignature(bytes, signBytes(bytes, other.privateKey), keys), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

// --- the committed catalog -----------------------------------------------------------

test('catalog/curated.json: signed, and every pinned recipe validates', () => {
  const file = path.join(ROOT, 'catalog', 'curated.json');
  const bytes = fs.readFileSync(file);
  const sig = fs.readFileSync(file + '.sig', 'utf8');
  const pub = fs.readFileSync(path.join(ROOT, 'catalog', 'catalog-key.pub.pem'), 'utf8');
  assert.equal(verifyCatalog(bytes, sig, pub), true, 'signature does not verify');
  const cat = JSON.parse(bytes);
  const tasks = new Set(loadTasks().map((t) => t.id));
  assert.equal(cat.schema, 1);
  assert.deepEqual(Object.keys(cat.weights), ['usage', 'maturity', 'maintenance', 'friendly', 'install']);
  assert.ok(cat.apps.length >= 100, `only ${cat.apps.length} apps`);
  const ids = new Set();
  for (const a of cat.apps) {
    assert.match(a.id, /^([a-z0-9_.-]+\/[a-z0-9_.-]+|app\/[a-z0-9-]+)$/, a.id);
    assert.ok(!ids.has(a.id), `duplicate ${a.id}`);
    ids.add(a.id);
    assert.ok(a.tasks.length >= 1 && a.tasks.length <= 3 && a.tasks.every((t) => tasks.has(t)), `${a.id} tasks`);
    assert.ok(['very-high', 'high', 'medium', 'low'].includes(a.usage), `${a.id} usage`);
    assert.ok(a.license, `${a.id} license`);
    assert.ok(a.summary_zh && ['flathub', 'draft', 'editor'].includes(a.summary_zh_source), `${a.id} summary_zh`);
    const oses = Object.keys(a.platforms);
    assert.ok(oses.length >= 1, `${a.id} has no platform`);
    for (const osName of oses) {
      const p = a.platforms[osName];
      assert.ok(['linux', 'windows', 'mac'].includes(osName));
      assert.deepEqual(validateRecipe(p.recipe, { pinned: true }), [], `${a.id} ${osName}`);
      assert.equal(p.recipe.repo, a.id);
      assert.ok(['pinned-github', 'pinned-scoop', 'pinned-homebrew', 'pinned-system'].includes(p.recipe.strategy));
      assert.equal(p.recipe.strategy === 'pinned-system', p.source === 'system', `${a.id} ${osName} source`);
      for (const s of p.recipe.steps.filter((x) => x.type === 'download')) assert.match(s.sha256, /^[0-9a-f]{64}$/);
      assert.ok(p.verified === null || typeof p.verified.ok === 'boolean');
    }
  }
  for (const a of cat.apps.filter((x) => x.agent)) assert.deepEqual(validateAgent(a.agent), [], `${a.id} agent`);
  const lo = cat.apps.find((a) => a.id === 'app/libreoffice');
  if (lo) assert.equal(lo.platforms.linux?.source, 'system', 'LibreOffice links the copy on the computer');
  const yt = cat.apps.find((a) => a.id === 'yt-dlp/yt-dlp');
  assert.ok(yt, 'yt-dlp is in the catalog');
  assert.equal(yt.kind, 'cli');
  assert.equal(yt.card, 'video-download');
  assert.ok(yt.platforms.linux);
  assert.ok(yt.agent, 'yt-dlp carries its agent verbs');
});
