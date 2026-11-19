// Shared by the mirror's prefetch script and server.
//
// A mirror holds the files that curated recipes download, laid out the way the
// app asks for them: <mirror base>/<host>/<path>, e.g.
//   https://mirror.example.cn/aas/github.com/o/r/releases/download/v1/a.zip
// It serves only files listed (with a sha256) in the signed catalog, and keeps a
// file only after its sha256 matched, so it is not an open proxy and cannot
// hand out anything the catalog doesn't name. The app checks every file again.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { verifySignature } from '../../src/engine/curated.js';

// The signed catalog in a directory (curated.json, .sig, catalog-key.pub.pem).
export function readCatalog(dir) {
  const bytes = fs.readFileSync(path.join(dir, 'curated.json'));
  const sig = fs.readFileSync(path.join(dir, 'curated.json.sig'), 'utf8');
  const pub = fs.readFileSync(path.join(dir, 'catalog-key.pub.pem'), 'utf8');
  if (!verifySignature(bytes, sig, pub)) throw new Error(`${dir}/curated.json: signature does not match`);
  return JSON.parse(bytes.toString('utf8'));
}

// Every pinned download in the catalog, all OSes: Map(key → {url, sha256, size, apps}).
export function catalogFiles(cat) {
  const files = new Map();
  for (const app of cat.apps || []) {
    for (const [os, p] of Object.entries(app.platforms || {})) {
      for (const s of p?.recipe?.steps || []) {
        if (s.type !== 'download' || !/^[0-9a-f]{64}$/.test(s.sha256 || '')) continue;
        const key = keyFor(s.url);
        if (!key) continue;
        const f = files.get(key) || { url: s.url, sha256: s.sha256, size: s.size || null, apps: [] };
        f.apps.push(`${app.id} (${os})`);
        files.set(key, f);
      }
    }
  }
  return files;
}

// "https://host/a/b.zip" → "host/a/b.zip"; null for anything that could leave the tree.
export function keyFor(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || u.search || u.username || u.password) return null;
  const segs = u.pathname.split('/').slice(1);
  if (!segs.length || segs.some((s) => !s || s === '.' || s === '..' || /[\\\0]/.test(decodeURIComponent(s)))) return null;
  return `${u.host}/${segs.join('/')}`;
}

export const cachePath = (root, key) => path.join(root, ...key.split('/'));

// Is the cached copy there and good? A sidecar <file>.sha256 written after the
// check saves re-hashing large files on every run.
export function isCached(root, key, sha256) {
  const file = cachePath(root, key);
  try {
    return fs.readFileSync(file + '.sha256', 'utf8').trim() === sha256 && fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// Download url into the cache, checking sha256 on the way. onChunk lets the
// server pass bytes on while they arrive. Returns the cached file path; on a
// mismatch nothing is kept and it throws.
export async function fetchVerified(root, key, { url, sha256 }, { fetchImpl = globalThis.fetch, onChunk, signal } = {}) {
  const file = cachePath(root, key);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.part`;
  try {
    const res = await fetchImpl(url, { redirect: 'follow', signal, headers: { 'User-Agent': 'awesome-app-store-mirror' } });
    if (!res.ok) throw new Error(`origin HTTP ${res.status}`);
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(tmp);
    for await (const chunk of Readable.fromWeb(res.body)) {
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      await onChunk?.(chunk);
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    const digest = hash.digest('hex');
    if (digest !== sha256) throw new Error(`sha256 mismatch for ${url}: got ${digest}`);
    await fsp.rename(tmp, file);
    await fsp.writeFile(file + '.sha256', sha256 + '\n');
    return file;
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}
