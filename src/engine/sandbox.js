// bubblewrap sandbox for CLI and web apps on Linux. The app sees system files
// read-only, its own folder, a private home and the network. Other folders are
// visible only when the user grants them (CLI Studio grants the folder of each
// file the user picks, for that run).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function sandboxAvailable(tools) {
  return process.platform === 'linux' && Boolean(tools.bwrap);
}

export function bwrapArgs({ bwrap, appDir, homeDir, runtimeDirs = [], grants = [], network = true, gpu = true, cwd, env = {} }) {
  const a = [bwrap, '--die-with-parent', '--new-session', '--unshare-all'];
  if (network) a.push('--share-net');
  for (const d of ['/usr', '/etc', '/opt', '/srv']) if (fs.existsSync(d)) a.push('--ro-bind', d, d);
  for (const d of ['/bin', '/lib', '/lib64', '/lib32', '/sbin']) {
    if (!fs.existsSync(d)) continue;
    const st = fs.lstatSync(d);
    if (st.isSymbolicLink()) a.push('--symlink', fs.readlinkSync(d), d);
    else a.push('--ro-bind', d, d);
  }
  a.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp');
  // GPUs, so local AI web apps can still use CUDA / ROCm / the render node
  if (gpu) {
    let devs = [];
    try { devs = fs.readdirSync('/dev').filter((d) => /^(nvidia.*|kfd|dri)$/.test(d)); } catch { /* no /dev */ }
    for (const d of devs) a.push('--dev-bind-try', '/dev/' + d, '/dev/' + d);
    if (devs.length) a.push('--ro-bind-try', '/sys', '/sys');
  }
  // DNS on systemd machines points into /run.
  for (const d of ['/run/systemd/resolve']) if (fs.existsSync(d)) a.push('--ro-bind', d, d);

  const realHome = os.homedir();
  a.push('--dir', path.dirname(realHome));
  a.push('--bind', homeDir, realHome);   // the app's private home sits where it expects $HOME
  for (const d of runtimeDirs) if (d && fs.existsSync(d)) a.push('--ro-bind', d, d);
  a.push('--bind', appDir, appDir);
  for (const g of grants) {
    if (!g?.path || !fs.existsSync(g.path)) continue;
    a.push(g.write ? '--bind' : '--ro-bind', g.path, g.path);
  }
  a.push('--setenv', 'HOME', realHome);
  for (const [k, v] of Object.entries(env)) a.push('--setenv', k, String(v));
  if (cwd) a.push('--chdir', cwd);
  a.push('--');
  return a;
}

// Folders a file argument needs: the folder of each path the user picked.
export function grantsForArgs(values, { write = true } = {}) {
  const out = new Map();
  for (const v of values) {
    if (typeof v !== 'string' || !path.isAbsolute(v)) continue;
    let p = v;
    try { if (!fs.statSync(p).isDirectory()) p = path.dirname(p); } catch { p = path.dirname(p); }
    if (p === '/' || p === os.homedir()) continue;   // never the whole disk or whole home by accident
    out.set(p, { path: p, write });
  }
  return [...out.values()];
}
