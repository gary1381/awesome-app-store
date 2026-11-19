// Runs a recipe's typed steps inside the app's own folder, then proves the
// result with a smoke check. A failed install restores the previous version.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import extractZip from 'extract-zip';
import { validateRecipe, describeStep } from './recipe.js';
import { run, politeCommand, politeEnv, dirSize, which } from './tools.js';
import { currentPlatform, pickAsset } from './platform.js';

const UA = { 'User-Agent': 'awesome-app-store' };
const NOT_ENTRY = /^(chrome-sandbox|chrome_crashpad_handler|crashpad_handler|.*-helper|uninstall.*|update.*|.*\.so(\.\d+)*|.*\.dylib|.*\.sh|xdg-.*|.*\.py|.*\.pl)$/i;

export class Installer {
  constructor({ paths, gh, tools, settings }) {
    this.paths = paths;
    this.gh = gh;
    this.tools = tools;
    this.settings = settings;
  }

  get cores() { return this.settings.get().cpuCores ?? 2; }

  async install({ facts, candidate, onEvent = () => {}, signal }) {
    const recipe = structuredClone(candidate.recipe);
    const errors = validateRecipe(recipe, { pinned: Boolean(candidate.pinned) });
    if (errors.length) throw new Error('This recipe is not valid: ' + errors.join('; '));
    const ap = this.paths.app(recipe.repo);
    const prev = ap.dir + '.prev';

    await fsp.rm(prev, { recursive: true, force: true });
    if (fs.existsSync(ap.dir)) await fsp.rename(ap.dir, prev);
    for (const d of [ap.dir, ap.dl, ap.pkg, ap.bin, ap.data, ap.home]) await fsp.mkdir(d, { recursive: true });

    const logFile = fs.createWriteStream(ap.log, { flags: 'a' });
    const log = (line) => { logFile.write(line + '\n'); onEvent({ type: 'log', line }); };
    const job = { ap, recipe, facts, log, emit: onEvent, signal, launch: recipe.launch };
    log(`# ${new Date().toISOString()} install ${recipe.repo} via ${recipe.strategy} ${recipe.version || ''}`);

    try {
      for (const [i, step] of recipe.steps.entries()) {
        if (signal?.aborted) throw new Error('Cancelled');
        const text = describeStep(step);
        onEvent({ type: 'step', index: i, total: recipe.steps.length, text });
        log(`## step ${i + 1}/${recipe.steps.length}: ${text}`);
        await this.#step(step, job);
      }
      onEvent({ type: 'step', index: recipe.steps.length, total: recipe.steps.length, text: 'Check that it runs on this computer' });
      const verified = await this.prove(job);
      log(`## check: ${verified.ok ? 'passed' : 'failed'} (${verified.check}) ${verified.output || ''}`);
      await fsp.rm(ap.dl, { recursive: true, force: true });
      await fsp.writeFile(ap.recipe, JSON.stringify({ ...recipe, launch: job.launch, provenAt: verified.ok ? Date.now() : null }, null, 2));
      await fsp.rm(prev, { recursive: true, force: true });
      logFile.end();
      return { launch: job.launch, verified, sizeBytes: dirSize(ap.dir) + (job.imageBytes || 0), icon: job.icon || null, displayName: job.displayName || null };
    } catch (err) {
      log(`## failed: ${err.message}`);
      logFile.end();
      await once(logFile, 'close').catch(() => {});
      const failedLog = await fsp.readFile(ap.log, 'utf8').catch(() => '');
      await fsp.rm(ap.dir, { recursive: true, force: true });
      if (fs.existsSync(prev)) await fsp.rename(prev, ap.dir);
      err.log = failedLog.split('\n').slice(-60).join('\n');
      throw err;
    }
  }

  // --- steps ------------------------------------------------------------------

  async #step(s, job) {
    const { ap } = job;
    switch (s.type) {
      case 'download':
        return this.download(s.url, path.join(ap.dl, s.file), { size: s.size, sha256: s.sha256, job });
      case 'source': {
        const file = path.join(ap.dl, s.file);
        await this.download(s.url, file, { job });
        await fsp.mkdir(ap.src, { recursive: true });
        return this.exec([this.#tar(), '-xzf', file, '--strip-components=1', '-C', ap.src], job, { polite: false });
      }
      case 'extract':
        return this.extract(path.join(ap.dl, s.file), ap.pkg, job);
      case 'appimage-unpack':
        return this.#appimage(path.join(ap.dl, s.file), job);
      case 'place-binary': {
        const dest = path.join(ap.pkg, s.name);
        await fsp.rename(path.join(ap.dl, s.file), dest);
        await fsp.chmod(dest, 0o755);
        return;
      }
      case 'dmg-copy':
        return this.#dmg(path.join(ap.dl, s.file), job);
      case 'find-entry':
        return this.#findEntry(s, job);
      case 'find-web-root':
        return this.#findWebRoot(job);
      case 'find-system':
        return this.#findSystem(s, job);
      case 'uv-tool': {
        const uv = await this.ensureUv(job);
        const args = ['tool', 'install', s.spec, ...(s.python ? ['--python', s.python] : [])];
        await this.exec([uv, ...args], job, { env: this.#uvEnv(ap) });
        return this.#checkCommands(job);
      }
      case 'uv-venv': {
        const uv = await this.ensureUv(job);
        return this.exec([uv, 'venv', path.join(ap.env, 'venv'), ...(s.python ? ['--python', s.python] : [])], job, { env: this.#uvEnv(ap) });
      }
      case 'uv-pip': {
        const uv = await this.ensureUv(job);
        const py = venvPython(ap);
        const what = s.requirements ? ['-r', path.join(ap.src, s.requirements)] : ['-e', ap.src];
        await this.exec([uv, 'pip', 'install', '--python', py, ...what, ...(s.extra || [])], job, { env: this.#uvEnv(ap) });
        return;
      }
      case 'npm-install': {
        const npm = await this.ensureNpm(job);
        await this.exec([npm, 'install', '--prefix', ap.pkg, '--no-fund', '--no-audit', '--omit=dev', s.spec], job, { env: this.#nodeEnv() });
        await this.#linkNodeBins(job);
        return this.#checkCommands(job);
      }
      case 'npm-ci': {
        const npm = await this.ensureNpm(job);
        const lock = fs.existsSync(path.join(ap.src, 'package-lock.json'));
        return this.exec([npm, lock ? 'ci' : 'install', '--no-fund', '--no-audit'], job, { cwd: ap.src, env: this.#nodeEnv() });
      }
      case 'npm-run': {
        const npm = await this.ensureNpm(job);
        return this.exec([npm, 'run', s.script], job, { cwd: ap.src, env: this.#nodeEnv() });
      }
      case 'container-pull':
        return this.exec([this.#containerEngine(), 'pull', s.image], job, { polite: false });
      case 'container-build':
        return this.exec([this.#containerEngine(), 'build', '-t', s.image, ap.src], job);
      case 'cargo-install': {
        if (!this.tools.cargo) throw new Error('Rust (cargo) is not installed on this computer');
        const what = s.crate ? [s.crate] : ['--git', s.git, ...(s.tag ? ['--tag', s.tag] : [])];
        await this.exec([this.tools.cargo, 'install', '--locked', '--root', ap.dir, ...what], job, {
          env: { CARGO_TARGET_DIR: path.join(ap.dir, 'build') },
        });
        await fsp.rm(path.join(ap.dir, 'build'), { recursive: true, force: true });
        return this.#checkCommands(job);
      }
      case 'go-install':
        if (!this.tools.go) throw new Error('Go is not installed on this computer');
        await this.exec([this.tools.go, 'install', s.module], job, { env: { GOBIN: ap.bin } });
        return this.#checkCommands(job);
      default:
        throw new Error(`Unknown step ${s.type}`);
    }
  }

  // With a known sha256, mirrors from settings are tried first (they may be
  // closer, e.g. inside China); the hash proves the file is the same, so a
  // bad or stale mirror only costs time. GitHub (or the original host) is last.
  async download(url, dest, opts = {}) {
    const mirrors = opts.sha256 ? (this.settings.get().mirrors || []) : [];
    const tries = [...mirrors.map((m) => mirrorUrl(m, url)), url];
    for (const [i, u] of tries.entries()) {
      try {
        return await this.#fetchTo(u, dest, { ...opts, original: u === url });
      } catch (err) {
        if (i === tries.length - 1 || opts.job?.signal?.aborted) throw err;
        opts.job?.log(`mirror ${new URL(u).host} failed (${err.message}); trying the next source`);
      }
    }
  }

  async #fetchTo(url, dest, { size, sha256, job, allowHosts, original = true } = {}) {
    const res = await fetch(url, { headers: UA, redirect: 'follow', signal: job?.signal });
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status} for ${path.basename(dest)}`);
    if (allowHosts && original && !allowHosts.test(res.url)) throw new Error(`Download redirected to an unexpected host: ${new URL(res.url).host}`);
    const total = Number(res.headers.get('content-length')) || size || 0;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(dest);
    let received = 0, last = 0;
    for await (const chunk of res.body) {
      hash.update(chunk);
      received += chunk.length;
      if (!out.write(chunk)) await once(out, 'drain');
      if (Date.now() - last > 150) { last = Date.now(); job?.emit({ type: 'progress', received, total }); }
    }
    out.end();
    await once(out, 'close');
    job?.emit({ type: 'progress', received, total: total || received });
    const digest = hash.digest('hex');
    if (sha256 && digest !== sha256.toLowerCase()) {
      await fsp.rm(dest, { force: true });
      throw new Error(`Checksum mismatch for ${path.basename(dest)}: the file is not the one ${original ? 'the source lists' : 'expected (mirror)'}. Nothing was installed.`);
    }
    job?.log(`downloaded ${path.basename(dest)} from ${new URL(url).host}, ${received} bytes, sha256 ${digest}${sha256 ? ' (matches)' : ''}`);
    return digest;
  }

  async extract(file, dest, job) {
    await fsp.mkdir(dest, { recursive: true });
    if (/\.zip$/i.test(file)) return extractZip(file, { dir: path.resolve(dest) });
    if (/\.deb$/i.test(file)) {
      if (this.tools.dpkgDeb) return this.exec([this.tools.dpkgDeb, '-x', file, dest], job, { polite: false });
      throw new Error('Unpacking .deb files needs dpkg-deb');
    }
    return this.exec([this.#tar(), '-xf', file, '-C', dest], job, { polite: false });
  }

  async exec(argv, job, { cwd, env = {}, polite = true, timeoutMs = 0, quiet = false } = {}) {
    const cores = this.cores;
    const full = polite ? politeCommand(argv[0], argv.slice(1), { cores, tools: this.tools }) : argv;
    job.log(`$ ${argv.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
    return run(full, {
      cwd: cwd || job.ap.dir,
      env: { ...politeEnv(cores), ...env },
      onLine: quiet ? null : (l) => job.log(l),
      signal: job.signal,
      timeoutMs,
    });
  }

  #tar() {
    if (!this.tools.tar) throw new Error('tar is not available');
    return this.tools.tar;
  }

  #containerEngine() {
    const e = this.tools.podman || this.tools.docker;
    if (!e) throw new Error('Running containers needs Podman or Docker');
    return e;
  }

  #uvEnv(ap) {
    return {
      UV_TOOL_DIR: path.join(ap.env, 'tools'),
      UV_TOOL_BIN_DIR: ap.bin,
      UV_PYTHON_INSTALL_DIR: path.join(this.paths.runtimes, 'python'),
      UV_CACHE_DIR: path.join(this.paths.runtimes, 'uv-cache'),
      UV_PYTHON_PREFERENCE: 'only-managed',
      UV_NO_PROGRESS: '1',
      VIRTUAL_ENV: '',
      CONDA_PREFIX: '',
    };
  }

  #nodeEnv() {
    const dir = this.tools.node ? path.dirname(this.tools.node) : null;
    return dir ? { PATH: dir + path.delimiter + process.env.PATH } : {};
  }

  async #appimage(file, job) {
    const { ap } = job;
    await fsp.chmod(file, 0o755);
    try {
      await this.exec([file, '--appimage-extract'], job, { cwd: ap.pkg, polite: false, timeoutMs: 300_000, quiet: true });
    } catch (err) {
      job.log(`could not unpack (${err.message.split('\n')[0]}); keeping the AppImage as is`);
      const dest = path.join(ap.pkg, path.basename(file));
      await fsp.rename(file, dest);
      job.launch = { ...job.launch, command: [path.relative(ap.dir, dest)], env: { APPIMAGE_EXTRACT_AND_RUN: '1' } };
      return;
    }
    const root = path.join(ap.pkg, 'squashfs-root');
    const desktop = (await fsp.readdir(root)).find((f) => f.endsWith('.desktop'));
    let kind = job.launch.kind === 'cli' ? 'cli' : 'gui';
    if (desktop) {
      const text = await fsp.readFile(path.join(root, desktop), 'utf8');
      job.displayName = text.match(/^Name=(.+)$/m)?.[1]?.trim() || null;
      if (/^Terminal=true/m.test(text)) kind = 'cli';
      const icon = text.match(/^Icon=(.+)$/m)?.[1]?.trim();
      for (const cand of [icon && `${icon}.png`, icon && `${icon}.svg`, '.DirIcon']) {
        if (!cand) continue;
        const p = path.join(root, cand);
        try {
          const real = await fsp.realpath(p);
          if (!real.startsWith(root)) continue;
          const ext = cand.endsWith('.svg') ? '.svg' : '.png';
          await fsp.copyFile(real, path.join(ap.dir, 'icon' + ext));
          job.icon = 'icon' + ext;
          break;
        } catch { /* no such icon */ }
      }
    }
    await fsp.rm(file, { force: true });
    job.launch = { ...job.launch, kind, command: ['pkg/squashfs-root/AppRun'] };
    await this.#link(path.join(root, 'AppRun'), job.facts.repo.toLowerCase(), job);
  }

  async #dmg(file, job) {
    const mount = path.join(job.ap.dl, 'mnt');
    await fsp.mkdir(mount, { recursive: true });
    await this.exec(['hdiutil', 'attach', '-nobrowse', '-readonly', '-mountpoint', mount, file], job, { polite: false });
    try {
      const app = (await fsp.readdir(mount)).find((f) => f.endsWith('.app'));
      if (!app) throw new Error('No .app inside the disk image');
      await this.exec(['cp', '-R', path.join(mount, app), job.ap.pkg], job, { polite: false });
      job.launch = { ...job.launch, kind: 'gui', command: [path.join('pkg', app)], macApp: true };
    } finally {
      await this.exec(['hdiutil', 'detach', mount], job, { polite: false }).catch(() => {});
    }
  }

  async #findEntry(s, job) {
    const { ap } = job;
    if (job.launch.command) return;      // AppImage / dmg already decided
    if (s.entry) return this.#exactEntry(s, job);
    const found = [];
    let gui = false;
    const hint = (s.hint || '').toLowerCase();
    const walk = async (dir, depth) => {
      if (depth > 5) return;
      for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name.endsWith('.app') && process.platform === 'darwin') found.push({ p, score: 90, macApp: true });
          else if (!/^(node_modules|__pycache__|\.git)$/.test(e.name)) await walk(p, depth + 1);
          continue;
        }
        if (/\.desktop$/.test(e.name) || e.name === 'app.asar' || /^lib(Qt\d|gtk-[34])/.test(e.name) || e.name === 'chrome_100_percent.pak') gui = true;
        if (!e.isFile() || NOT_ENTRY.test(e.name)) continue;
        if (!(await isProgram(p))) continue;
        const base = e.name.toLowerCase().replace(/\.exe$/, '');
        let score = 10 - depth * 3;
        if (base === hint) score += 100;
        else if (hint.startsWith(base) || base.startsWith(hint)) score += 50;
        else if (hint.replace(/[-_]/g, '').includes(base.replace(/[-_]/g, ''))) score += 25;
        if (path.basename(dir) === 'bin') score += 8;
        found.push({ p, score, size: (await fsp.stat(p)).size });
      }
    };
    await walk(ap.pkg, 0);
    if (!found.length) throw new Error('The download contains no program for this computer');
    found.sort((a, b) => b.score - a.score || b.size - a.size);
    const main = found[0];
    let kind = s.kind === 'auto' || !s.kind ? (gui ? 'gui' : 'cli') : s.kind;
    if (main.macApp) kind = 'gui';
    const commands = [];
    for (const f of found.slice(0, 12)) {
      const name = path.basename(f.p);
      if (!f.macApp && process.platform !== 'win32') await this.#link(f.p, name, job);
      commands.push(path.relative(ap.dir, f.p));
    }
    job.launch = { ...job.launch, kind, command: [path.relative(ap.dir, main.p)], commands, macApp: Boolean(main.macApp) };
    job.log(`program: ${job.launch.command[0]} (${kind}); others: ${commands.slice(1).join(', ') || 'none'}`);
  }

  // A pinned recipe names its program: Scoop's shortcut, a cask's .app.
  async #exactEntry(s, job) {
    const { ap } = job;
    const p = path.resolve(ap.pkg, s.entry);
    if (!p.startsWith(ap.pkg + path.sep)) throw new Error('The program path leaves the app folder');
    const st = await fsp.stat(p).catch(() => null);
    if (!st) throw new Error(`The download has no ${s.entry}`);
    const macApp = st.isDirectory() && p.endsWith('.app');
    if (st.isFile() && process.platform !== 'win32') {
      await fsp.chmod(p, 0o755).catch(() => {});
      await this.#link(p, path.basename(p), job);
    }
    const command = [path.relative(ap.dir, p)];
    job.launch = { ...job.launch, kind: s.kind || job.launch.kind || 'gui', command, commands: command, macApp };
    job.log(`program: ${command[0]} (${job.launch.kind})`);
  }

  async #findWebRoot(job) {
    const { ap } = job;
    const pages = [];
    const walk = async (dir, depth) => {
      if (depth > 3) return;
      for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (/\.html?$/i.test(e.name)) pages.push({ p, depth, index: /^index\.html?$/i.test(e.name), size: (await fsp.stat(p)).size });
      }
    };
    await walk(ap.pkg, 0);
    pages.sort((a, b) => (b.index - a.index) || (a.depth - b.depth) || (b.size - a.size));
    if (!pages.length) throw new Error('The bundle has no web page in it');
    const page = pages[0].p;
    job.launch = { ...job.launch, kind: 'static', root: path.relative(ap.dir, path.dirname(page)), page: path.basename(page) };
  }

  // An app the computer already has (LibreOffice from the system's package
  // manager): link it into the app folder so launching, verbs and the check
  // work as for any other app. Removing the app removes only the link.
  async #findSystem(s, job) {
    const { ap } = job;
    let found = null;
    for (const name of s.names) if ((found = which(name))) break;
    for (const p of s.paths || []) if (!found && fs.existsSync(p)) found = p;
    if (!found) throw new Error(`${s.label || s.names[0]} is not available on this computer. Install it first (for example from your system's software center), then try again.`);
    const name = path.basename(found);
    if (process.platform !== 'win32') await this.#link(found, name, job);
    const command = process.platform === 'win32' ? [found] : [`bin/${name}`];
    job.launch = { ...job.launch, kind: s.kind || job.launch.kind || 'gui', command, commands: command, system: true };
    job.log(`program: ${found} (already on this computer)`);
  }

  async #link(target, name, job) {
    const link = path.join(job.ap.bin, name);
    await fsp.rm(link, { force: true });
    await fsp.symlink(path.relative(job.ap.bin, target), link);
  }

  async #linkNodeBins(job) {
    const binDir = path.join(job.ap.pkg, 'node_modules', '.bin');
    for (const name of await fsp.readdir(binDir).catch(() => [])) {
      await this.#link(await fsp.realpath(path.join(binDir, name)), name, job);
    }
  }

  async #checkCommands(job) {
    const { ap } = job;
    const want = job.launch.command?.[0];
    if (want && fs.existsSync(path.join(ap.dir, want))) return;
    const bins = (await fsp.readdir(ap.bin).catch(() => [])).filter((b) => !/^(python[\d.]*|pip[\d.]*|activate.*)$/.test(b));
    if (!bins.length) throw new Error('The install finished but produced no program');
    job.launch = { ...job.launch, command: [`bin/${bins[0]}`], commands: bins.map((b) => `bin/${b}`) };
  }

  // --- prove ------------------------------------------------------------------

  async prove(job) {
    const { ap, launch } = job;
    const at = Date.now();
    try {
      if (launch.kind === 'cli' && launch.command) {
        const exe = path.join(ap.dir, launch.command[0]);
        for (const flag of ['--version', '--help', '-h']) {
          try {
            const { out } = await run([exe, flag], { cwd: ap.home, env: { ...runtimePath(this), HOME: ap.home, NO_COLOR: '1' }, timeoutMs: 20_000 });
            return { ok: true, check: `${path.basename(exe)} ${flag}`, output: firstLine(out), at };
          } catch { /* try the next flag */ }
        }
        return { ok: false, check: `${path.basename(exe)} --version / --help`, output: 'The program did not answer', at };
      }
      if (launch.system) {
        const exe = path.isAbsolute(launch.command[0]) ? launch.command[0] : path.join(ap.dir, launch.command[0]);
        const { out } = await run([exe, '--version'], { cwd: ap.home, env: { HOME: ap.home }, timeoutMs: 60_000 });
        return { ok: true, check: `${path.basename(exe)} --version`, output: firstLine(out), at };
      }
      if (launch.kind === 'gui') {
        const exe = path.join(ap.dir, launch.command[0]);
        const ok = launch.macApp ? fs.existsSync(exe) : await isProgram(exe);
        if (ok && !launch.macApp) {
          const missing = await missingLibraries(exe);
          if (missing) return { ok: false, check: 'system libraries present', output: missing, at };
        }
        return { ok, check: 'program present and executable', output: launch.command[0], at };
      }
      if (launch.kind === 'static') {
        const page = path.join(ap.dir, launch.root || 'src', launch.page || 'index.html');
        return { ok: fs.existsSync(page), check: 'web page present', output: path.relative(ap.dir, page), at };
      }
      if (launch.container) {
        const engine = this.#containerEngine();
        const { out } = await run([engine, 'image', 'inspect', '--format', '{{.Size}}', launch.container.image], { timeoutMs: 30_000 });
        job.imageBytes = Number(out.trim()) || 0;
        return { ok: true, check: 'container image present', output: launch.container.image, at };
      }
      if (launch.python) {
        const mod = { streamlit: 'streamlit', gradio: 'gradio', uvicorn: 'uvicorn', flask: 'flask' }[launch.command.find((c) => ['streamlit', 'uvicorn', 'flask'].includes(c)) || 'gradio'];
        const { out } = await run([venvPython(ap), '-c', `import ${mod}; print(${mod}.__version__ if hasattr(${mod}, '__version__') else 'ok')`], { timeoutMs: 60_000 });
        return { ok: true, check: `python imports ${mod}`, output: firstLine(out), at };
      }
      if (launch.node) {
        return { ok: fs.existsSync(path.join(ap.src, 'node_modules')), check: 'node libraries installed', output: '', at };
      }
      return { ok: false, check: 'none', output: 'No check for this kind of app', at };
    } catch (err) {
      return { ok: false, check: 'smoke test', output: err.message.split('\n')[0], at };
    }
  }

  // --- runtimes the store fetches for itself ---------------------------------

  async ensureUv(job) {
    if (this.tools.uv) return this.tools.uv;
    const dir = path.join(this.paths.runtimes, 'uv');
    const own = which('uv', [dir]);
    if (own) return (this.tools.uv = own);
    job.log('uv is not installed: fetching it from github.com/astral-sh/uv');
    const releases = await this.gh.releases('astral-sh', 'uv', 3);
    const asset = pickAsset(releases.find((r) => !r.prerelease).assets.map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url, digest: a.digest })), currentPlatform(), 'uv')[0];
    if (!asset) throw new Error('No uv build for this computer');
    const tmp = path.join(dir, 'tmp');
    await fsp.mkdir(tmp, { recursive: true });
    const file = path.join(tmp, asset.name);
    await this.download(asset.url, file, { size: asset.size, sha256: asset.digest?.replace(/^sha256:/, ''), job });
    await this.extract(file, tmp, job);
    const exe = process.platform === 'win32' ? 'uv.exe' : 'uv';
    const found = await findFile(tmp, exe);
    if (!found) throw new Error('uv archive had no uv program');
    await fsp.copyFile(found, path.join(dir, exe));
    await fsp.chmod(path.join(dir, exe), 0o755);
    await fsp.rm(tmp, { recursive: true, force: true });
    return (this.tools.uv = path.join(dir, exe));
  }

  async ensureNpm(job) {
    if (this.tools.npm) return this.tools.npm;
    const dir = path.join(this.paths.runtimes, 'node');
    const own = which('npm', [path.join(dir, 'bin'), dir]);
    if (own) { this.tools.node = which('node', [path.join(dir, 'bin'), dir]); return (this.tools.npm = own); }
    job.log('Node.js is not installed: fetching the current LTS from nodejs.org');
    const index = await (await fetch('https://nodejs.org/dist/index.json', { headers: UA })).json();
    const lts = index.find((v) => v.lts);
    const plat = currentPlatform();
    const os = { linux: 'linux', mac: 'darwin', windows: 'win' }[plat.os];
    const ext = plat.os === 'windows' ? 'zip' : 'tar.xz';
    const name = `node-${lts.version}-${os}-${plat.arch}.${ext}`;
    const base = `https://nodejs.org/dist/${lts.version}/`;
    const sums = await (await fetch(base + 'SHASUMS256.txt', { headers: UA })).text();
    const sha = sums.split('\n').find((l) => l.endsWith('  ' + name))?.split(/\s+/)[0];
    const tmp = dir + '.tmp';
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.mkdir(tmp, { recursive: true });
    await this.download(base + name, path.join(tmp, name), { sha256: sha, job, allowHosts: /^https:\/\/nodejs\.org\// });
    await this.extract(path.join(tmp, name), tmp, job);
    const inner = (await fsp.readdir(tmp)).find((f) => f.startsWith('node-') && !f.endsWith(ext));
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.rename(path.join(tmp, inner), dir);
    await fsp.rm(tmp, { recursive: true, force: true });
    this.tools.node = which('node', [path.join(dir, 'bin'), dir]);
    return (this.tools.npm = which('npm', [path.join(dir, 'bin'), dir]));
  }
}

export function venvPython(ap) {
  return process.platform === 'win32' ? path.join(ap.env, 'venv', 'Scripts', 'python.exe') : path.join(ap.env, 'venv', 'bin', 'python');
}

export function runtimePath(installer) {
  const dirs = [installer.tools.node && path.dirname(installer.tools.node)].filter(Boolean);
  return dirs.length ? { PATH: dirs.join(path.delimiter) + path.delimiter + process.env.PATH } : {};
}

// Linux only: an AppImage or binary built for a newer system starts, then
// dies with "GLIBC_2.38 not found". ldd says so without starting the app.
// For an AppImage's AppRun script, check the programs in its usr/bin.
async function missingLibraries(exe) {
  if (process.platform !== 'linux' || !which('ldd')) return null;
  let elves = [exe];
  const head = await fsp.readFile(exe).then((b) => b.subarray(0, 4)).catch(() => Buffer.alloc(0));
  if (head[0] !== 0x7f) {
    const bin = path.join(path.dirname(exe), 'usr', 'bin');
    elves = (await fsp.readdir(bin).catch(() => [])).map((n) => path.join(bin, n)).slice(0, 6);
  }
  for (const e of elves) {
    let out = '';
    try { out = (await run(['ldd', e], { timeoutMs: 10_000 })).out; } catch (err) { out = err.out || ''; }
    const bad = out.split('\n').find((l) => /not found/.test(l));
    if (bad) {
      const ver = bad.match(/version `([^']+)' not found/);
      return ver ? `This build needs ${ver[1]}, newer than this computer has` : `Missing library: ${bad.trim().split(/\s/)[0]}`;
    }
  }
  return null;
}

async function isProgram(p) {
  try {
    if (process.platform === 'win32') return /\.(exe|cmd|bat)$/i.test(p);
    const st = await fsp.stat(p);
    if (!st.isFile() || !(st.mode & 0o111)) return false;
    const fd = await fsp.open(p, 'r');
    const buf = Buffer.alloc(4);
    await fd.read(buf, 0, 4, 0);
    await fd.close();
    const elf = buf[0] === 0x7f && buf.toString('latin1', 1, 4) === 'ELF';
    const macho = [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(buf.readUInt32BE(0));
    const script = buf[0] === 0x23 && buf[1] === 0x21;
    return elf || macho || script;
  } catch { return false; }
}

async function findFile(dir, name) {
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const f = await findFile(p, name); if (f) return f; }
    else if (e.name === name) return p;
  }
  return null;
}

function firstLine(s) {
  return String(s).split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 160) || '';
}

// https://mirror.example/aas + https://github.com/o/r/… → https://mirror.example/aas/github.com/o/r/…
export function mirrorUrl(base, url) {
  return String(base).replace(/\/+$/, '') + '/' + String(url).replace(/^https?:\/\//, '');
}
