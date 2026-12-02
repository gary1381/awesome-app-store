// Offline unit tests: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { pickAsset, classifyAsset } from '../src/engine/platform.js';
import { parseHelp, buildArgv, isMetaOption } from '../src/engine/helpparse.js';
import { parseTomlLite, readPython, readCargo, parseDockerRuns, detectPyApp, pythonRequest } from '../src/engine/manifests.js';
import { parseAwesomeList, looksLikeList } from '../src/engine/catalog.js';
import { validateRecipe, describeStep } from '../src/engine/recipe.js';
import { planCandidates } from '../src/engine/strategies.js';
import { bwrapArgs, grantsForArgs } from '../src/engine/sandbox.js';
import { parseRepoRef, GitHub } from '../src/engine/github.js';
import { trustReport } from '../src/engine/trust.js';
import { Paths } from '../src/engine/paths.js';
import { Installer } from '../src/engine/installer.js';
import { Settings } from '../src/engine/library.js';
import { detectTools } from '../src/engine/tools.js';
import { Engine } from '../src/engine/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const help = (name) => fs.readFileSync(path.join(HERE, 'fixtures', 'help', name + '.txt'), 'utf8');
const LINUX = { os: 'linux', arch: 'x64', libc: 'gnu' };
const MAC_ARM = { os: 'mac', arch: 'arm64', libc: null };
const WIN = { os: 'windows', arch: 'x64', libc: null };
const assets = (...names) => names.map((name) => ({ name, size: 1000, url: `https://github.com/x/y/releases/download/v1/${name}` }));

// ---------- platform ----------
test('picks the right release asset per platform', () => {
  const rg = assets(
    'ripgrep-15.2.0-aarch64-apple-darwin.tar.gz', 'ripgrep-15.2.0-x86_64-apple-darwin.tar.gz',
    'ripgrep-15.2.0-x86_64-pc-windows-msvc.zip', 'ripgrep-15.2.0-x86_64-pc-windows-gnu.zip',
    'ripgrep-15.2.0-x86_64-unknown-linux-musl.tar.gz', 'ripgrep-15.2.0-x86_64-unknown-linux-musl.tar.gz.sha256',
    'ripgrep-15.2.0-armv7-unknown-linux-gnueabihf.tar.gz', 'ripgrep_15.2.0-1_amd64.deb', 'ripgrep-15.2.0-i686-unknown-linux-gnu.tar.gz',
  );
  assert.equal(pickAsset(rg, LINUX, 'ripgrep')[0].name, 'ripgrep-15.2.0-x86_64-unknown-linux-musl.tar.gz');
  assert.equal(pickAsset(rg, MAC_ARM, 'ripgrep')[0].name, 'ripgrep-15.2.0-aarch64-apple-darwin.tar.gz');
  assert.match(pickAsset(rg, WIN, 'ripgrep')[0].name, /windows-msvc\.zip$/);

  const kp = assets('KeePassXC-2.8.0-1-x86_64.AppImage', 'KeePassXC-2.8.0-1-x86_64.AppImage.DIGEST', 'KeePassXC-2.8.0-arm64.dmg',
    'KeePassXC-2.8.0-x86_64.dmg', 'KeePassXC-2.8.0-Win64.msi', 'KeePassXC-2.8.0-Win64.zip', 'keepassxc-2.8.0-src.tar.xz');
  assert.equal(pickAsset(kp, LINUX)[0].name, 'KeePassXC-2.8.0-1-x86_64.AppImage');
  assert.equal(pickAsset(kp, MAC_ARM)[0].name, 'KeePassXC-2.8.0-arm64.dmg');
  assert.equal(pickAsset(kp, WIN)[0].name, 'KeePassXC-2.8.0-Win64.zip');

  const yt = assets('yt-dlp', 'yt-dlp.exe', 'yt-dlp_linux', 'yt-dlp_linux_aarch64', 'yt-dlp_macos', 'yt-dlp.tar.gz', 'SHA2-256SUMS');
  assert.equal(pickAsset(yt, LINUX, 'yt-dlp')[0].name, 'yt-dlp_linux');
  assert.equal(pickAsset(yt, WIN, 'yt-dlp')[0].name, 'yt-dlp.exe');
});

test('skips checksums, sources and other CPUs', () => {
  for (const n of ['x.tar.gz.sha256', 'checksums.txt', 'app-src.tar.gz', 'app.sig', 'latest-linux.yml']) assert.ok(classifyAsset(n).skip, n);
  assert.equal(pickAsset(assets('tool-linux-s390x.tar.gz', 'tool-linux-riscv64.tar.gz'), LINUX).length, 0);
  assert.equal(pickAsset(assets('tool-linux-arm64.tar.gz'), LINUX).length, 0);
});

// ---------- --help parsing ----------
test('parses clap help (ripgrep): positionals, groups, value types', () => {
  const s = parseHelp(help('rg'), { command: 'rg' });
  assert.deepEqual(s.positionals.map((p) => p.name), ['PATTERN', 'PATH']);
  assert.ok(s.positionals[1].variadic);
  assert.ok(s.options.length > 90);
  const ctx = s.options.find((o) => o.long === '--context');
  assert.equal(ctx.short, '-C');
  assert.equal(ctx.type, 'number');
  assert.ok(new Set(s.options.map((o) => o.group)).size >= 5);
});

test('parses argparse help (httpie) with choices', () => {
  const s = parseHelp(help('http'), { command: 'http' });
  assert.deepEqual(s.positionals.map((p) => p.name), ['METHOD', 'URL', 'REQUEST_ITEM']);
  const pretty = s.options.find((o) => o.long === '--pretty');
  assert.deepEqual(pretty.choices, ['all', 'colors', 'format', 'none']);
});

test('parses choices and defaults from continuation lines (bat, uv)', () => {
  const bat = parseHelp(help('bat'), { command: 'bat' });
  const color = bat.options.find((o) => o.long === '--color');
  assert.deepEqual(color.choices, ['auto', 'never', 'always']);
  assert.equal(color.default, 'auto');
  assert.equal(bat.options.find((o) => o.long === '--paging').type, 'choice');   // not the "--paging=never'" in prose
  const uv = parseHelp(help('uv'), { command: 'uv' });
  assert.deepEqual(uv.options.find((o) => o.long === '--color').choices, ['auto', 'always', 'never']);
  assert.ok(uv.commands.some((c) => c.name === 'pip'));
  assert.ok(uv.options.some((o) => o.long === '--verbose'));
});

test('parses cobra (podman), GNU (ls) and hand-written (fzf) help', () => {
  assert.ok(parseHelp(help('podman')).commands.some((c) => c.name === 'run'));
  const ls = parseHelp(help('ls'), { command: 'ls' });
  assert.equal(ls.positionals[0].name, 'FILE');
  assert.ok(ls.options.find((o) => o.long === '--all'));
  assert.equal(ls.options[0].group, 'Options');
  const fzf = parseHelp(help('fzf'), { command: 'fzf' });
  assert.deepEqual(fzf.options.find((o) => o.long === '--scheme').choices, ['default', 'path', 'history']);
});

test('builds argv from form values', () => {
  const s = parseHelp(help('rg'), { command: 'rg' });
  s.options = s.options.filter((o) => !isMetaOption(o));
  const argv = buildArgv(s, { options: { '--ignore-case': true, '--context': '2' }, positionals: ['TODO', ['/tmp/a', '/tmp/b']] });
  assert.deepEqual(argv, ['--ignore-case', '--context=2', 'TODO', '/tmp/a', '/tmp/b']);
});

// ---------- manifests ----------
test('reads pyproject scripts, setup.cfg entry points and Cargo bins', () => {
  const py = readPython({ 'pyproject.toml': '[project]\nname = "demo-tool"\nrequires-python = ">=3.9,<3.13"\ndependencies = [\n  "rich",\n  "click>=8",\n]\n\n[project.scripts]\ndemo = "demo.cli:main"\n"demo-admin" = \'demo.admin:main\'\n' });
  assert.equal(py.name, 'demo-tool');
  assert.deepEqual(Object.keys(py.scripts), ['demo', 'demo-admin']);
  assert.deepEqual(py.deps, ['rich', 'click>=8']);
  assert.equal(pythonRequest(py.requiresPython), '3.12');
  const cfg = readPython({ 'setup.cfg': '[metadata]\nname = oldtool\n\n[options.entry_points]\nconsole_scripts =\n    oldtool = oldtool.main:run\n' });
  assert.deepEqual(cfg.scripts, { oldtool: 'oldtool.main:run' });
  const cargo = readCargo({ 'Cargo.toml': '[package]\nname = "zap"\n\n[[bin]]\nname = "zap"\npath = "src/main.rs"\n\n[[bin]]\nname = "zapd"\n' });
  assert.deepEqual(cargo.bins, ['zap', 'zapd']);
  assert.equal(parseTomlLite('[tool.poetry.scripts]\nfoo = "a:b"').tool.poetry.scripts.foo, 'a:b');
});

test('finds docker run commands in a README', () => {
  const md = 'Run it:\n\n```sh\ndocker run -d --name kuma --restart=always \\\n  -p 3001:3001 -v uptime-kuma:/app/data \\\n  louislam/uptime-kuma:2\n```\n';
  const [r] = parseDockerRuns(md);
  assert.equal(r.image, 'louislam/uptime-kuma:2');
  assert.deepEqual(r.ports, [{ host: 3001, container: 3001 }]);
  assert.deepEqual(r.volumes, [{ host: 'uptime-kuma', container: '/app/data' }]);
  assert.deepEqual(parseDockerRuns('docker run -p 8080:80 -e A=1 <image>'), []);
});

test('detects Python web apps', () => {
  assert.equal(detectPyApp({ 'app.py': 'import streamlit as st\nst.title("x")' }).framework, 'streamlit');
  const f = detectPyApp({ 'main.py': 'from fastapi import FastAPI\napi = FastAPI()\n' });
  assert.equal(f.framework, 'fastapi');
  assert.equal(f.appVar, 'api');
});

// ---------- awesome lists ----------
test('turns an awesome list into sections of repos', () => {
  const md = `# Awesome Things\n\n## Notes\n\n- [Memos](https://usememos.com) - Privacy-first notes. ([Demo](https://demo.usememos.com), [Source Code](https://github.com/usememos/memos)) \`MIT\` \`Go\`\n- [Joplin](https://github.com/laurent22/joplin) - Note taking app.\n\n## Media\n\n* [mpv](https://github.com/mpv-player/mpv): A media player.\n- [Not a repo](https://example.com) - skipped\n- [Sponsor](https://github.com/sponsors/someone)\n`;
  const s = parseAwesomeList(md);
  assert.deepEqual(s.map((x) => x.title), ['Notes', 'Media']);
  assert.deepEqual(s[0].items.map((i) => `${i.owner}/${i.repo}`), ['usememos/memos', 'laurent22/joplin']);
  assert.equal(s[0].items[0].description, 'Privacy-first notes.');
  assert.deepEqual(s[0].items[0].tags, ['MIT', 'Go']);
  assert.equal(s[1].items.length, 1);
});

test('reads badge-style entries and marks lists of lists', () => {
  const md = [
    '## Audio',
    '- [![Open-Source Software][oss icon]](https://github.com/qarmin/czkawka) [Czkawka](https://github.com/qarmin/czkawka) - Finds duplicates.',
    '- [![Open-Source Software][oss icon]](https://github.com/dialect-app/dialect/) [Dialect](https://apps.gnome.org/Dialect/) - A translation app.',
    '- [[Un]MuteMic](https://github.com/CocoaHeadsBrasil/MuteUnmuteMic) - Mutes the mic.',
    '- **[Bat](https://github.com/sharkdp/bat)** - cat with wings.',
  ].join('\n');
  const items = parseAwesomeList(md)[0].items;
  assert.deepEqual(items.map((i) => i.name), ['Czkawka', 'Dialect', '[Un]MuteMic', 'Bat']);
  assert.deepEqual(items.map((i) => i.description), ['Finds duplicates.', 'A translation app.', 'Mutes the mic.', 'cat with wings.']);
  assert.ok(items.every((i) => !i.list));

  const lists = parseAwesomeList('- [Node.js](https://github.com/sindresorhus/awesome-nodejs)\n- [iOS](https://github.com/vsouza/awesome-ios)\n- [Frontend](https://github.com/dypsilon/frontend-dev-bookmarks)');
  assert.ok(lists[0].items.every((i) => i.list), 'mostly lists: every entry opens as a list');
  assert.deepEqual(['awesome', 'awesome-python', 'Awesome-Linux-Software-zh_CN', 'rust-awesome'].map((r) => looksLikeList(r)), [false, true, true, true]);
  assert.equal(looksLikeList('frontend-dev-bookmarks', ['awesome-list']), true);
});

test('search has its own budget and seeds repo pages', async () => {
  const calls = [];
  const repoObj = { name: 'tool', owner: { login: 'acme', avatar_url: '' }, full_name: 'acme/tool', default_branch: 'main' };
  const fetchImpl = async (url) => {
    calls.push(url);
    const search = url.includes('/search/');
    return new Response(JSON.stringify(search ? { total_count: 1, items: [repoObj] } : repoObj), {
      headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': search ? '9' : '57', 'x-ratelimit-limit': search ? '10' : '60', 'x-ratelimit-resource': search ? 'search' : 'core' },
    });
  };
  const gh = new GitHub({ cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'aas-gh-')), fetchImpl });
  const res = await gh.search('tool');
  assert.equal(gh.rate.remaining, null, 'a search does not touch the hourly budget');
  assert.equal(gh.rates.search.remaining, 9);
  gh.seedRepo(res.items[0]);
  assert.equal((await gh.repo('acme', 'tool')).full_name, 'acme/tool');
  assert.equal(calls.length, 1, 'opening a search result costs no repo call');
});

// ---------- recipes ----------
test('recipe validation refuses unsafe recipes', () => {
  const ok = { schema: 1, repo: 'a/b', steps: [{ type: 'download', url: 'https://github.com/a/b/releases/download/v1/x.tar.gz', file: 'x.tar.gz' }], launch: { kind: 'cli' } };
  assert.deepEqual(validateRecipe(ok), []);
  const bad = (patch) => validateRecipe({ ...ok, ...patch }).length > 0;
  assert.ok(bad({ steps: [{ type: 'download', url: 'https://evil.example/x', file: 'x' }] }));
  assert.ok(bad({ steps: [{ type: 'download', url: ok.steps[0].url, file: '../x' }] }));
  assert.ok(bad({ steps: [{ type: 'shell', cmd: 'curl x | sh' }] }));
  assert.ok(bad({ steps: [{ type: 'uv-tool', spec: 'x; rm -rf ~' }] }));
  assert.ok(bad({ launch: { kind: 'cli', command: ['../../bin/sh'] } }));
  assert.match(describeStep({ type: 'download', file: 'x.tar.gz', size: 2_300_000, sha256: 'ab' }), /2\.3 MB.*sha256/);
});

// ---------- strategies ----------
function facts(patch) {
  return {
    owner: 'acme', repo: 'tool', id: 'acme/tool', ref: 'main', files: [], manifests: {}, readme: '', releases: [],
    info: { description: 'A command-line tool', topics: [], language: 'Go', stars: 2000, homepage: '', createdAt: '2020-01-01T00:00:00Z', pushedAt: new Date().toISOString(), license: 'MIT', archived: false, fork: false },
    ...patch,
  };
}
const ghStub = (json = {}) => ({ json: async (url) => json[url] ?? null });
const tools = { uv: '/usr/bin/uv', npm: '/usr/bin/npm', podman: '/usr/bin/podman', cargo: null, go: null };

test('ranks a ready-made build above building from source', async () => {
  const f = facts({
    manifests: { 'go.mod': 'module github.com/acme/tool\n', 'main.go': 'package main\n' },
    releases: [{ tag: 'v1.2.0', prerelease: false, assets: [{ name: 'tool_1.2.0_linux_amd64.tar.gz', size: 5e6, url: 'https://github.com/acme/tool/releases/download/v1.2.0/tool_1.2.0_linux_amd64.tar.gz', digest: 'sha256:' + 'a'.repeat(64) }] }],
  });
  const c = await planCandidates(f, { gh: ghStub(), tools, platform: LINUX });
  assert.equal(c[0].strategy, 'release-binary');
  assert.equal(c[0].recipe.steps[0].sha256, 'a'.repeat(64));
  const go = c.find((x) => x.strategy === 'go');
  assert.equal(go.available, false);
  assert.match(go.reason, /go/);
});

test('uses PyPI only when the package links back to the repo', async () => {
  const f = facts({ info: { ...facts().info, language: 'Python' }, manifests: { 'pyproject.toml': '[project]\nname = "tool"\n[project.scripts]\ntool = "tool:main"\n' } });
  const linked = { 'https://pypi.org/pypi/tool/json': { info: { version: '2.0', project_urls: { Source: 'https://github.com/acme/tool' } }, urls: [{ packagetype: 'bdist_wheel' }] } };
  const squat = { 'https://pypi.org/pypi/tool/json': { info: { version: '9.9', project_urls: { Source: 'https://github.com/someone-else/tool' } }, urls: [] } };
  const a = await planCandidates(f, { gh: ghStub(linked), tools, platform: LINUX });
  assert.equal(a[0].strategy, 'pypi');
  assert.equal(a[0].recipe.steps[0].spec, 'tool==2.0');
  const b = await planCandidates(f, { gh: ghStub(squat), tools, platform: LINUX });
  assert.ok(!b.some((x) => x.strategy === 'pypi'));
  assert.equal(b[0].strategy, 'python-git');
});

test('container from README needs a namespaced image the README does not build itself', async () => {
  const mk = (readme) => facts({ readme, info: { ...facts().info, description: 'Self-hosted web tool' } });
  const ok = await planCandidates(mk('docker run -d -p 8080:80 acme/tool:latest'), { gh: ghStub(), tools, platform: LINUX });
  assert.equal(ok[0].strategy, 'container');
  assert.equal(ok[0].recipe.launch.container.port, 80);
  const local = await planCandidates(mk('docker build -t acme/tool .\ndocker run -p 8080:80 acme/tool'), { gh: ghStub(), tools, platform: LINUX });
  assert.ok(!local.some((x) => x.strategy === 'container'));
  const bare = await planCandidates(mk('docker run -p 8080:80 tool'), { gh: ghStub(), tools, platform: LINUX });
  assert.ok(!bare.some((x) => x.strategy === 'container'));
});

// ---------- sandbox / trust / refs ----------
test('sandbox binds a private home and only granted folders', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'aas-app-'));
  const granted = fs.mkdtempSync(path.join(os.tmpdir(), 'aas-grant-'));
  const a = bwrapArgs({ bwrap: '/usr/bin/bwrap', appDir: app, homeDir: path.join(app, 'home'), grants: [{ path: granted, write: false }] });
  const s = a.join(' ');
  assert.ok(a.includes('--unshare-all') && a.includes('--share-net') && a.includes('--die-with-parent'));
  assert.ok(s.includes(`--bind ${path.join(app, 'home')} ${os.homedir()}`));
  assert.ok(s.includes(`--ro-bind ${granted} ${granted}`));
  assert.equal(a.at(-1), '--');
  assert.deepEqual(grantsForArgs([os.homedir(), '/', 'relative']), []);
  // gpu: false leaves the GPU device nodes out
  const noGpu = bwrapArgs({ bwrap: '/usr/bin/bwrap', appDir: app, homeDir: path.join(app, 'home'), gpu: false }).join(' ');
  assert.doesNotMatch(noGpu, /\/dev\/(nvidia|dri|kfd)/);
});

test('repo refs and trust report', () => {
  assert.deepEqual(parseRepoRef('https://github.com/BurntSushi/ripgrep.git'), { owner: 'BurntSushi', repo: 'ripgrep' });
  assert.deepEqual(parseRepoRef('sharkdp/bat'), { owner: 'sharkdp', repo: 'bat' });
  assert.equal(parseRepoRef('not a repo'), null);
  const t = trustReport(facts({ info: { ...facts().info, archived: true, stars: 3 } }), null);
  assert.equal(t.level, 'care');
});

// ---------- installer, offline ----------
// A fake GitHub release: a tar.gz holding a shell-script "program", served by a
// stubbed fetch. Exercises download → sha256 → extract → find-entry → prove.
test('installs a release archive, verifies it, and rolls back on a bad checksum', { skip: process.platform === 'win32' && 'the fake program is a shell script' }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aas-inst-'));
  const stage = path.join(tmp, 'stage', 'tool-1.0');
  fs.mkdirSync(stage, { recursive: true });
  fs.writeFileSync(path.join(stage, 'tool'), '#!/bin/sh\necho "tool 1.0"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(stage, 'README'), 'hi');
  const tgz = path.join(tmp, 'tool-1.0-linux-x86_64.tar.gz');
  execFileSync('tar', ['-czf', tgz, '-C', path.join(tmp, 'stage'), 'tool-1.0']);
  const bytes = fs.readFileSync(tgz);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const url = 'https://github.com/acme/tool/releases/download/v1.0/tool-1.0-linux-x86_64.tar.gz';

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => (u === url ? new Response(bytes, { headers: { 'content-length': String(bytes.length) } }) : new Response('no', { status: 404 }));
  t.after(() => { globalThis.fetch = realFetch; });

  const paths = new Paths(path.join(tmp, 'home')).ensure();
  const inst = new Installer({ paths, gh: null, tools: detectTools(paths), settings: new Settings(paths.settings) });
  const candidate = { recipe: { schema: 1, repo: 'acme/tool', strategy: 'release-binary', version: 'v1.0', steps: [
    { type: 'download', url, file: path.basename(url), sha256: sha },
    { type: 'extract', file: path.basename(url) },
    { type: 'find-entry', hint: 'tool', kind: 'cli' },
  ], launch: { kind: 'cli' } } };
  const events = [];
  const res = await inst.install({ facts: facts(), candidate, onEvent: (e) => events.push(e) });
  assert.equal(res.verified.ok, true);
  assert.equal(res.verified.output, 'tool 1.0');
  assert.deepEqual(res.launch.command, ['pkg/tool-1.0/tool']);
  assert.ok(fs.existsSync(path.join(paths.app('acme/tool').bin, 'tool')));
  assert.ok(events.some((e) => e.type === 'progress'));

  const bad = structuredClone(candidate);
  bad.recipe.steps[0].sha256 = 'b'.repeat(64);
  await assert.rejects(inst.install({ facts: facts(), candidate: bad }), /Checksum mismatch/);
  assert.ok(fs.existsSync(path.join(paths.app('acme/tool').bin, 'tool')), 'previous install restored');
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------- engine, offline ----------
// A tiny fake GitHub: one awesome list and one plain library.
function fakeGitHub(seen) {
  const listReadme = '# Awesome Tools\n\n## Tools\n\n' + Array.from({ length: 20 }, (_, i) => `- [Tool ${i}](https://github.com/acme/tool${i}) - Tool number ${i}.`).join('\n');
  const repo = (name, extra = {}) => ({ name, full_name: `acme/${name}`, owner: { login: 'acme', avatar_url: '' }, default_branch: 'main', stargazers_count: 10, created_at: '2020-01-01T00:00:00Z', pushed_at: new Date().toISOString(), topics: [], license: null, html_url: `https://github.com/acme/${name}`, ...extra });
  return async (url, opts = {}) => {
    seen.push({ url, auth: opts.headers?.Authorization || null });
    const json = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '50', 'x-ratelimit-limit': '60' } });
    const m = url.match(/^https:\/\/api\.github\.com\/repos\/acme\/([\w-]+)(\/contents|\/releases)?/);
    if (m && !m[2]) return json(repo(m[1]));
    if (m && m[2] === '/contents') return json([{ name: 'README.md', type: 'file', size: 10 }]);
    if (m && m[2] === '/releases') return json([]);
    if (url.includes('/acme/my-tools/main/README.md')) return new Response(listReadme);
    if (url.includes('/acme/libthing/main/README.md')) return new Response('# libthing\n\n## Installation\n\nAdd it to your build.\n');
    return new Response('not found', { status: 404 });
  };
}

test('an app page tells a list from an app', async (t) => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeGitHub(seen);
  t.after(() => { globalThis.fetch = realFetch; });
  const engine = new Engine({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'aas-eng-')) });
  const list = await engine.details('acme/my-tools');
  assert.deepEqual(list.list, { count: 20 });
  const lib = await engine.details('acme/libthing');
  assert.equal(lib.list, null);
  assert.equal(lib.candidates.length, 0);
  await engine.shutdown();
});

test('GitHub CLI login: opt-in, in memory, sent only to the API', { skip: process.platform === 'win32' && 'the fake program is a shell script' }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aas-ghcli-'));
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\n[ -f "$(dirname "$0")/signed-out" ] && exit 1\necho fake-token-123\n', { mode: 0o755 });
  const saved = { PATH: process.env.PATH, GITHUB_TOKEN: process.env.GITHUB_TOKEN, GH_TOKEN: process.env.GH_TOKEN };
  process.env.PATH = bin + path.delimiter + process.env.PATH;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeGitHub(seen);
  t.after(() => {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });

  const root = path.join(tmp, 'home');
  const engine = new Engine({ root });
  await engine.ghReady;
  assert.equal(engine.gh.token, null, 'off until the user opts in');
  const s = await engine.setSettings({ useGhLogin: true });
  assert.equal(s.tokenSource, 'gh');
  await engine.details('acme/libthing');
  assert.ok(seen.some((r) => r.url.startsWith('https://api.github.com/') && r.auth === 'Bearer fake-token-123'));
  assert.ok(seen.filter((r) => !r.url.startsWith('https://api.github.com/')).every((r) => !r.auth), 'raw files never get the token');
  assert.doesNotMatch(fs.readFileSync(engine.paths.settings, 'utf8'), /fake-token/, 'never saved');

  fs.writeFileSync(path.join(bin, 'signed-out'), '');
  await engine.setSettings({ useGhLogin: false });
  await assert.rejects(engine.setSettings({ useGhLogin: true }), /not signed in/);
  assert.equal(engine.getSettings().useGhLogin, false);
  assert.equal(engine.gh.token, null);
  await engine.shutdown();
  fs.rmSync(tmp, { recursive: true, force: true });
});
