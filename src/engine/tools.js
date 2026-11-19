// Finding programs on PATH, and running child processes politely (few cores,
// low priority) with their output streamed line by line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export function which(cmd, extraDirs = []) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  const dirs = [...extraDirs, ...(process.env.PATH || '').split(path.delimiter)].filter(Boolean);
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, cmd + e);
      try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* keep looking */ }
    }
  }
  return null;
}

export function detectTools(paths) {
  const rt = paths.runtimes;
  const uv = which('uv', [path.join(rt, 'uv')]);
  const npm = which('npm', [path.join(rt, 'node', 'bin')]);
  const tools = {
    uv, npm, node: which('node', [path.join(rt, 'node', 'bin')]),
    podman: which('podman'), docker: which('docker'), cargo: which('cargo'), go: which('go'),
    bwrap: process.platform === 'linux' ? which('bwrap') : null,
    taskset: process.platform === 'linux' ? which('taskset') : null,
    nice: process.platform !== 'win32' ? which('nice') : null,
    tar: which('tar'), dpkgDeb: which('dpkg-deb'), gh: which('gh'),
  };
  return tools;
}

// The last `cores` CPUs, at low priority: an install never takes the machine.
export function politeCommand(cmd, args, { cores = 2, tools = {} } = {}) {
  const n = os.availableParallelism?.() || os.cpus().length;
  let full = [cmd, ...args];
  if (tools.nice) full = [tools.nice, '-n', '10', ...full];
  if (tools.taskset && cores > 0 && cores < n) {
    const list = Array.from({ length: cores }, (_, i) => n - cores + i).join(',');
    full = [tools.taskset, '-c', list, ...full];
  }
  return full;
}

export function politeEnv(cores = 2) {
  const c = String(Math.max(1, cores));
  return {
    CARGO_BUILD_JOBS: c, MAKEFLAGS: `-j${c}`, CMAKE_BUILD_PARALLEL_LEVEL: c, GOMAXPROCS: c,
    UV_CONCURRENT_BUILDS: '1', UV_CONCURRENT_INSTALLS: c, npm_config_jobs: c,
  };
}

// Run to completion; every output line goes to onLine. Rejects on non-zero exit.
export function run(argv, { cwd, env, onLine, timeoutMs = 0, signal, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd, env: { ...process.env, ...env }, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '', tail = [];
    const feed = (buf) => {
      const s = buf.toString();
      out += s;
      if (out.length > 2_000_000) out = out.slice(-1_000_000);
      for (const line of s.split(/\r?\n|\r/)) {
        if (!line.trim()) continue;
        tail.push(line); if (tail.length > 40) tail.shift();
        onLine?.(line);
      }
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    if (input != null) child.stdin.end(input);
    let timer = timeoutMs ? setTimeout(() => { child.kill('SIGKILL'); }, timeoutMs) : null;
    const onAbort = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolve({ code, out });
      else {
        const err = new Error(`${path.basename(argv[0])} ${argv.slice(1, 3).join(' ')} failed (${sig || 'exit ' + code})\n${tail.slice(-12).join('\n')}`);
        err.code = code; err.out = out;
        reject(err);
      }
    });
  });
}

export function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { total += fs.statSync(p).size; } catch { /* gone */ } }
    }
  }
  return total;
}
