// Real installs from GitHub. Needs the network; skipped unless AAS_E2E=1.
//   AAS_E2E=1 npm run test:e2e
// Uses its own data folder (AAS_E2E_HOME or a temp dir), never your real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Engine } from '../../src/engine/index.js';

const skip = process.env.AAS_E2E !== '1' && 'set AAS_E2E=1 to run real installs';
const root = process.env.AAS_E2E_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'aas-e2e-'));
const engine = skip ? null : new Engine({ root });

const CASES = [
  // repo, expected strategy, expected kind
  ['junegunn/fzf', 'release-binary', 'cli'],          // tar.gz with one binary
  ['BurntSushi/ripgrep', 'release-binary', 'cli'],    // tar.gz with a folder inside
  ['yt-dlp/yt-dlp', 'release-binary', 'cli'],         // a bare binary as the asset
  ['httpie/cli', 'pypi', 'cli'],                      // Python package via uv
  ['gchq/CyberChef', 'release-web', 'static'],        // zipped web app
  ['keepassxreboot/keepassxc', 'release-binary', 'gui'], // AppImage, unpacked
];

for (const [repo, strategy, kind] of CASES) {
  test(`install ${repo}`, { skip, timeout: 600_000 }, async () => {
    const d = await engine.details(repo);
    assert.equal(d.candidates[0].strategy, strategy);
    const app = await engine.install(repo, 0);
    assert.equal(app.kind, kind);
    assert.equal(app.verified.ok, true, `${app.verified.check}: ${app.verified.output}`);
  });
}

async function runToEnd(id, raw) {
  const run = engine.cliRun(id, { raw });
  const code = await new Promise((resolve) => engine.on('event', (e) => e.runId === run.runId && e.type === 'exit' && resolve(e.code)));
  return { code, sandboxed: run.sandboxed, output: engine.runner.get(run.runId).output.join('') };
}

test('CLI run is sandboxed and sees only granted folders', { skip, timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.aas-e2e-grant-'));
  fs.writeFileSync(path.join(dir, 'visible.txt'), 'x');
  try {
    const granted = await runToEnd('burntsushi/ripgrep', ['--files', dir]);
    assert.equal(granted.code, 0);
    assert.match(granted.output, /visible\.txt/);
    if (!granted.sandboxed) return;                          // no bubblewrap here: nothing more to check
    // the whole home folder is never granted: inside the sandbox it is the app's private home
    const home = await runToEnd('burntsushi/ripgrep', ['--files', '--hidden', os.homedir()]);
    assert.doesNotMatch(home.output, /visible\.txt/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('static web app serves its page', { skip, timeout: 60_000 }, async () => {
  const run = await engine.launch('gchq/cyberchef');
  const status = await new Promise((resolve) => http.get(run.url, (res) => { res.resume(); resolve(res.statusCode); }));
  assert.equal(status, 200);
  await engine.stop(run.runId);
});

test('uninstall removes the folder', { skip, timeout: 60_000 }, async () => {
  assert.equal(await engine.uninstall('yt-dlp/yt-dlp'), true);
  assert.equal(fs.existsSync(engine.paths.app('yt-dlp/yt-dlp').dir), false);
  await engine.shutdown();
});
