// Starts installed apps and keeps track of them.
//   cli    → one run per CLI Studio command, output streamed
//   gui    → detached desktop program
//   web    → process or container on a free local port, "ready" once it answers
//   static → the store's own little web server
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { bwrapArgs, sandboxAvailable } from './sandbox.js';
import { venvPython } from './installer.js';
import { politeCommand } from './tools.js';

const URL_IN_OUTPUT = /https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1?\])(?::(\d{2,5}))?[^\s'"<>)]*/;

export class Runner extends EventEmitter {
  constructor({ paths, tools, settings }) {
    super();
    this.paths = paths;
    this.tools = tools;
    this.settings = settings;
    this.runs = new Map();
  }

  list() {
    return [...this.runs.values()].map(publicRun);
  }

  get(runId) {
    return this.runs.get(runId);
  }

  #emit(run, type, extra = {}) {
    this.emit('run', { runId: run.runId, appId: run.appId, type, ...extra });
  }

  #new(app, kind) {
    const run = {
      runId: crypto.randomUUID(), appId: app.id, name: app.name, kind, startedAt: Date.now(), status: 'starting',
      url: null, urlPath: app.launch.path || '/', output: [], sandboxed: false,
    };
    this.runs.set(run.runId, run);
    return run;
  }

  #out(run, text) {
    run.output.push(text);
    if (run.output.length > 2000) run.output.splice(0, run.output.length - 1500);
    this.#emit(run, 'out', { text });
  }

  #runtimeDirs() {
    const dirs = [path.join(this.paths.runtimes, 'python'), path.join(this.paths.runtimes, 'node')];
    if (this.tools.node) dirs.push(path.dirname(path.dirname(fs.realpathSync(this.tools.node))));
    return dirs;
  }

  #useSandbox(app) {
    const s = this.settings.get();
    return s.sandbox !== false && app.sandbox !== false && sandboxAvailable(this.tools);
  }

  // Resolve a recipe command to an absolute argv.
  #argv(app, command) {
    const ap = this.paths.app(app.id);
    return command.map((c, i) => {
      if (i > 0) return c;
      if (c === 'python') return venvPython(ap);
      if (c === 'npm') return this.tools.npm || 'npm';
      if (path.isAbsolute(c)) return c;          // an app already on the computer (find-system, Windows)
      return path.join(ap.dir, c);
    });
  }

  #spawn(run, app, argv, { env = {}, cwd, grants = [], sandbox, detached = false }) {
    const ap = this.paths.app(app.id);
    const pathDirs = [ap.bin, this.tools.node && path.dirname(this.tools.node)].filter(Boolean);
    const baseEnv = {
      ...process.env,
      ...env,
      PATH: pathDirs.join(path.delimiter) + path.delimiter + process.env.PATH,
      COLUMNS: '120',
    };
    let full = argv;
    if (sandbox) {
      full = [...bwrapArgs({
        bwrap: this.tools.bwrap, appDir: ap.dir, homeDir: ap.home, runtimeDirs: this.#runtimeDirs(),
        grants, network: app.network !== false, cwd: cwd || ap.home, env: { PATH: baseEnv.PATH, ...env },
      }), ...argv];
      run.sandboxed = true;
    } else if (!detached) {
      baseEnv.HOME = app.kind === 'gui' ? baseEnv.HOME : ap.home;
    }
    const logFd = detached ? fs.openSync(path.join(ap.dir, 'run.log'), 'a') : null;
    const child = spawn(full[0], full.slice(1), {
      cwd: sandbox ? undefined : (cwd || (app.kind === 'gui' ? process.env.HOME : ap.home)),
      env: baseEnv,
      stdio: detached ? ['ignore', logFd, logFd] : ['pipe', 'pipe', 'pipe'],
      detached,
      windowsHide: !detached,
    });
    if (logFd != null) fs.closeSync(logFd);      // the child holds its own copy
    run.child = child;
    run.pid = child.pid;
    if (!detached) {
      const feed = (b) => this.#out(run, b.toString());
      child.stdout.on('data', feed);
      child.stderr.on('data', feed);
    }
    child.on('error', (err) => { this.#out(run, `\n[could not start: ${err.message}]\n`); this.#finish(run, -1); });
    child.on('exit', (code, sig) => this.#finish(run, code ?? (sig ? 128 : -1), sig));
    return child;
  }

  #finish(run, code, sig) {
    if (run.status === 'exited') return;
    run.status = 'exited';
    run.exitCode = code;
    run.endedAt = Date.now();
    this.#emit(run, 'exit', { code, signal: sig || null });
    // keep finished CLI runs for a while so the UI can show them; drop servers at once
    setTimeout(() => this.runs.delete(run.runId), run.kind === 'cli' ? 600_000 : 1000).unref?.();
  }

  // --- entry points -----------------------------------------------------------

  async start(app, { args = [], grants = [], subcommand = [] } = {}) {
    const launch = app.launch;
    if (launch.kind === 'cli') return this.runCli(app, { args: [...subcommand, ...args], grants });
    if (launch.kind === 'gui') return this.#startGui(app, args);
    if (launch.kind === 'static') return this.#startStatic(app);
    if (launch.kind === 'web') return launch.container ? this.#startContainer(app) : this.#startWebProcess(app);
    throw new Error(`Don't know how to start a ${launch.kind} app`);
  }

  runCli(app, { args = [], grants = [], command } = {}) {
    const run = this.#new(app, 'cli');
    const argv = this.#argv(app, [command || app.launch.command[0], ...args]);
    run.argv = [path.basename(argv[0]), ...args];
    const sandbox = this.#useSandbox(app);
    this.#spawn(run, app, argv, { grants, sandbox, env: app.launch.env });
    run.status = 'running';
    this.#emit(run, 'start', { argv: run.argv, sandboxed: run.sandboxed, grants: grants.map((g) => g.path) });
    return publicRun(run);
  }

  // One agent verb: run to the end and hand back stdout and stderr apart.
  // cwd is the run's folder in the AI workspace; grants are the only other
  // folders the app can see. network: false cuts the app off the internet.
  capture(app, { args = [], command, grants = [], cwd, env = {}, network = false, timeoutMs = 120_000, maxBytes = 8_000_000, signal } = {}) {
    const run = this.#new(app, 'agent');
    const ap = this.paths.app(app.id);
    let argv = this.#argv(app, [command || app.launch.command[0], ...args]);
    run.argv = [path.basename(argv[0]), ...args];
    const sandbox = this.#useSandbox(app);
    const pathDirs = [ap.bin, this.tools.node && path.dirname(this.tools.node)].filter(Boolean);
    const baseEnv = { ...process.env, ...app.launch.env, ...env, PATH: pathDirs.join(path.delimiter) + path.delimiter + process.env.PATH, COLUMNS: '120', NO_COLOR: '1', PAGER: 'cat' };
    if (sandbox) {
      argv = [...bwrapArgs({
        bwrap: this.tools.bwrap, appDir: ap.dir, homeDir: ap.home, runtimeDirs: this.#runtimeDirs(),
        grants, network, gpu: false, cwd, env: { PATH: baseEnv.PATH, NO_COLOR: '1' },
      }), ...argv];
      run.sandboxed = true;
    } else {
      baseEnv.HOME = ap.home;
    }
    argv = politeCommand(argv[0], argv.slice(1), { cores: this.settings.get().cpuCores ?? 2, tools: this.tools });
    run.status = 'running';
    this.#emit(run, 'start', { argv: run.argv, sandboxed: run.sandboxed, agent: true });
    const t0 = Date.now();
    return new Promise((resolve) => {
      const child = spawn(argv[0], argv.slice(1), { cwd: sandbox ? undefined : cwd, env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      run.child = child;
      run.pid = child.pid;
      const out = { stdout: [], stderr: [], n: { stdout: 0, stderr: 0 }, cut: false };
      const keep = (which) => (b) => {
        if (out.n[which] >= maxBytes) { out.cut = true; return; }
        out[which].push(b);
        out.n[which] += b.length;
        if (which === 'stderr') this.#out(run, b.toString());
      };
      child.stdout.on('data', keep('stdout'));
      child.stderr.on('data', keep('stderr'));
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
      const onAbort = () => child.kill('SIGTERM');
      signal?.addEventListener('abort', onAbort, { once: true });
      const done = (code, sig, error) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.#finish(run, code, sig);
        resolve({
          code, signal: sig || null, error: error || null, timedOut, truncated: out.cut, sandboxed: run.sandboxed, ms: Date.now() - t0,
          stdout: Buffer.concat(out.stdout).toString('utf8'), stderr: Buffer.concat(out.stderr).toString('utf8'),
        });
      };
      child.on('error', (err) => done(-1, null, err.message));
      child.on('close', (code, sig) => done(code ?? (sig ? 128 : -1), sig));
    });
  }

  writeInput(runId, text) {
    const run = this.runs.get(runId);
    if (!run?.child?.stdin?.writable) return false;
    if (text == null) run.child.stdin.end();
    else run.child.stdin.write(text);
    return true;
  }

  #startGui(app, args = []) {
    const run = this.#new(app, 'gui');
    const ap = this.paths.app(app.id);
    let argv;
    if (app.launch.macApp) argv = ['open', '-W', '-a', path.join(ap.dir, app.launch.command[0]), ...args];
    else argv = [...this.#argv(app, app.launch.command), ...args];
    const child = this.#spawn(run, app, argv, { detached: true, env: app.launch.env });
    child.unref();
    run.status = 'running';
    this.#emit(run, 'start', { argv: [path.basename(argv[0])] });
    this.#emit(run, 'ready', {});
    return publicRun(run);
  }

  async #startStatic(app) {
    const run = this.#new(app, 'static');
    const ap = this.paths.app(app.id);
    const root = path.resolve(ap.dir, app.launch.root || 'src');
    const server = http.createServer((req, res) => serveFile(root, req, res));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    run.server = server;
    run.port = server.address().port;
    run.url = `http://127.0.0.1:${run.port}/${encodeURI(app.launch.page || '')}`;
    run.status = 'ready';
    this.#emit(run, 'start', {});
    this.#emit(run, 'ready', { url: run.url });
    return publicRun(run);
  }

  async #startWebProcess(app) {
    const run = this.#new(app, 'web');
    const port = await freePort();
    const fill = (v) => String(v).replaceAll('{port}', String(port));
    const ap = this.paths.app(app.id);
    const argv = this.#argv(app, app.launch.command).map((a, i) => (i ? fill(a) : a));
    const env = Object.fromEntries(Object.entries(app.launch.env || {}).map(([k, v]) => [k, fill(v)]));
    const cwd = app.launch.cwd ? path.join(ap.dir, app.launch.cwd) : ap.home;
    run.port = port;
    this.#spawn(run, app, argv, { env, cwd, sandbox: this.#useSandbox(app) });
    run.status = 'running';
    this.#emit(run, 'start', { port, sandboxed: run.sandboxed });
    this.#waitReady(run, port);
    return publicRun(run);
  }

  async #startContainer(app) {
    const c = app.launch.container;
    const engine = this.tools.podman || this.tools.docker;
    if (!engine) throw new Error('Running this app needs Podman or Docker');
    const run = this.#new(app, 'web');
    const ap = this.paths.app(app.id);
    const port = await freePort();
    const name = 'aas-' + app.id.replace(/[^a-z0-9]+/g, '-');
    await new Promise((r) => spawn(engine, ['rm', '-f', name], { stdio: 'ignore' }).on('exit', r).on('error', r));
    const args = ['run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}:${c.port}`];
    for (const v of c.volumes || []) {
      const host = path.join(ap.data, v.name);
      fs.mkdirSync(host, { recursive: true });
      args.push('-v', `${host}:${v.container}`);
    }
    for (const [k, v] of Object.entries(c.env || {})) args.push('-e', `${k}=${v}`);
    if (c.gpu && engine.endsWith('podman')) args.push('--device', 'nvidia.com/gpu=all');
    else if (c.gpu) args.push('--gpus', 'all');
    args.push(c.image, ...(c.args || []));
    run.container = { engine, name };
    run.port = port;
    run.sandboxed = true;
    this.#out(run, `$ ${path.basename(engine)} ${args.join(' ')}\n`);
    const started = await new Promise((resolve) => {
      const p = spawn(engine, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      p.stdout.on('data', (b) => { out += b; });
      p.stderr.on('data', (b) => { out += b; this.#out(run, b.toString()); });
      p.on('exit', (code) => resolve({ code, out }));
      p.on('error', (err) => resolve({ code: -1, out: err.message }));
    });
    if (started.code !== 0) {
      this.#out(run, started.out);
      this.#finish(run, started.code);
      throw new Error('The container did not start: ' + started.out.split('\n').filter(Boolean).slice(-2).join(' '));
    }
    const logs = spawn(engine, ['logs', '-f', name], { stdio: ['ignore', 'pipe', 'pipe'] });
    const feed = (b) => this.#out(run, b.toString());
    logs.stdout.on('data', feed);
    logs.stderr.on('data', feed);
    logs.on('exit', () => this.#finish(run, 0));
    run.child = logs;
    run.status = 'running';
    this.#emit(run, 'start', { port, container: name });
    this.#waitReady(run, port);
    return publicRun(run);
  }

  async #waitReady(run, port, timeoutMs = 240_000) {
    const t0 = Date.now();
    let target = port;
    while (Date.now() - t0 < timeoutMs && run.status === 'running') {
      const fromOutput = run.output.join('').match(URL_IN_OUTPUT);
      if (fromOutput?.[1] && Number(fromOutput[1]) !== target && !run.container) {
        if (await portOpen(Number(fromOutput[1]))) target = Number(fromOutput[1]);
      }
      if (await httpAnswers(target)) {
        run.status = 'ready';
        run.url = `http://127.0.0.1:${target}${run.urlPath || '/'}`;
        this.#emit(run, 'ready', { url: run.url });
        return;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    if (run.status === 'running') this.#out(run, `\n[still not answering on port ${target} after ${Math.round(timeoutMs / 1000)} s]\n`);
  }

  async stop(runId) {
    const run = this.runs.get(runId);
    if (!run) return false;
    if (run.server) { run.server.close(); run.server.closeAllConnections?.(); this.#finish(run, 0); }
    if (run.container) {
      await new Promise((r) => spawn(run.container.engine, ['stop', '-t', '5', run.container.name], { stdio: 'ignore' }).on('exit', r).on('error', r));
    }
    if (run.child && run.child.exitCode == null) {
      try {
        if (run.kind === 'gui' && run.pid) process.kill(-run.pid, 'SIGTERM');
        else run.child.kill('SIGTERM');
      } catch { run.child.kill('SIGTERM'); }
      setTimeout(() => { if (run.child.exitCode == null) run.child.kill('SIGKILL'); }, 4000).unref?.();
    }
    if (run.kind === 'gui') this.#finish(run, 0);
    return true;
  }

  async stopAll({ includeGui = false } = {}) {
    await Promise.all([...this.runs.values()].filter((r) => includeGui || r.kind !== 'gui').map((r) => this.stop(r.runId)));
  }

  stopApp(appId) {
    return Promise.all([...this.runs.values()].filter((r) => r.appId === appId).map((r) => this.stop(r.runId)));
  }
}

function publicRun(r) {
  return {
    runId: r.runId, appId: r.appId, name: r.name, kind: r.kind, status: r.status, url: r.url, port: r.port,
    startedAt: r.startedAt, exitCode: r.exitCode ?? null, argv: r.argv || null, sandboxed: r.sandboxed,
    output: r.output.slice(-200).join(''),
  };
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function portOpen(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    sock.setTimeout(800);
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => resolve(false));
    sock.once('timeout', () => { sock.destroy(); resolve(false); });
  });
}

function httpAnswers(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 1500 }, (res) => { res.resume(); resolve(true); });
    req.once('error', () => resolve(false));
    req.once('timeout', () => { req.destroy(); resolve(false); });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json', '.webp': 'image/webp',
};

function serveFile(root, req, res) {
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  let file = path.resolve(root, '.' + rel);
  if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  try { if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html'); } catch { /* 404 below */ }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}
