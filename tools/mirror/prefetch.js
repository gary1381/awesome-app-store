#!/usr/bin/env node
// Fill a mirror with every file the signed catalog's recipes download, so the
// first user in a slow region doesn't wait for GitHub. Run it after each new
// catalog (nightly). The output folder can be served as-is by any static host
// or CDN at <mirror base>/, or by tools/mirror/server.js.
//
//   node tools/mirror/prefetch.js --catalog catalog --out /srv/aas-mirror [--jobs 2] [--prune]
//
// --prune deletes cached files the catalog no longer lists. A summary of what
// is there goes to <out>/index.json.
import fs from 'node:fs';
import path from 'node:path';
import { readCatalog, catalogFiles, isCached, fetchVerified, cachePath } from './lib.js';

function args(argv) {
  const o = { catalog: 'catalog', out: null, jobs: 2, prune: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--catalog') o.catalog = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--jobs') o.jobs = Math.max(1, Math.min(8, Number(argv[++i]) || 2));
    else if (a === '--prune') o.prune = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

export async function prefetch({ catalog, out, jobs = 2, prune = false, fetchImpl, log = console.log }) {
  const cat = readCatalog(catalog);
  const files = catalogFiles(cat);
  const queue = [...files.entries()];
  const result = { generatedAt: cat.generatedAt, files: files.size, cached: 0, fetched: 0, failed: [], pruned: 0, bytes: 0 };
  async function worker() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const [key, f] = item;
      if (isCached(out, key, f.sha256)) { result.cached++; continue; }
      try {
        await fetchVerified(out, key, f, { fetchImpl });
        result.fetched++;
        log(`fetched ${key}`);
      } catch (err) {
        result.failed.push({ key, apps: f.apps, error: err.message });
        log(`FAILED ${key}: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: jobs }, worker));
  for (const [key] of files) {
    try { result.bytes += fs.statSync(cachePath(out, key)).size; } catch { /* failed */ }
  }
  if (prune) result.pruned = pruneOthers(out, new Set([...files.keys()].map((k) => cachePath(out, k))));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({ ...result, at: new Date().toISOString() }, null, 2));
  return result;
}

function pruneOthers(root, keep) {
  let n = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (p === path.join(root, 'index.json')) continue;
      const base = p.replace(/\.sha256$/, '');
      if (!keep.has(base)) { fs.rmSync(p, { force: true }); if (p === base) n++; }
    }
  };
  if (fs.existsSync(root)) walk(root);
  return n;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const o = args(process.argv.slice(2));
  if (o.help || !o.out) {
    console.log('usage: node tools/mirror/prefetch.js --catalog <dir> --out <dir> [--jobs 2] [--prune]');
    process.exit(o.help ? 0 : 2);
  }
  const r = await prefetch(o);
  console.log(`${r.files} files: ${r.cached} already there, ${r.fetched} fetched, ${r.failed.length} failed, ${r.pruned} pruned; ${(r.bytes / 1e9).toFixed(2)} GB`);
  process.exit(r.failed.length ? 1 : 0);
}
