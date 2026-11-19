// Cached, polite HTTP for the curation pipeline.
//
// Every raw response is kept under the cache folder, so a rerun costs nothing
// and --cache-only works offline. Requests to one host go one at a time, with
// a minimum gap for services that ask for it (Repology: 1 a second).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const UA = 'awesome-app-store-curate/0.1 (+https://github.com/gary1381/awesome-app-store)';
export const DEFAULT_CACHE = process.env.CURATE_CACHE || path.join(os.tmpdir(), 'aas-curate-cache');

const GAP_MS = { 'repology.org': 1100, 'flathub.org': 60, 'api.github.com': 250 };

export class CacheMiss extends Error {}

export class Fetcher {
  constructor({ dir = DEFAULT_CACHE, cacheOnly = false, maxAgeHours = 20, log = () => {} } = {}) {
    this.dir = dir;
    this.cacheOnly = cacheOnly;
    this.maxAgeMs = maxAgeHours * 3_600_000;
    this.log = log;
    this.queues = new Map();     // host → tail of its request chain
    this.counts = {};            // host → network requests made this run
    fs.mkdirSync(dir, { recursive: true });
  }

  #file(host, key, ext) {
    const d = path.join(this.dir, host);
    fs.mkdirSync(d, { recursive: true });
    return path.join(d, crypto.createHash('sha1').update(key).digest('hex').slice(0, 20) + ext);
  }

  // One host, one request at a time, at least GAP_MS apart.
  #queued(host, fn) {
    const prev = this.queues.get(host) || Promise.resolve();
    const gap = GAP_MS[host] || 0;
    const next = prev.catch(() => {}).then(async () => {
      try { return await fn(); } finally { if (gap) await new Promise((r) => setTimeout(r, gap)); }
    });
    this.queues.set(host, next);
    return next;
  }

  // type: json | text | buffer. key: cache key (defaults to the URL; POST
  // bodies should pass their own). headers are sent but never cached.
  async get(url, { type = 'json', headers = {}, method = 'GET', body = null, key = null, maxAgeHours = null, allow404 = true } = {}) {
    const host = new URL(url).hostname;
    const ck = key || `${method} ${url}`;
    const meta = this.#file(host, ck, '.json');
    const bin = type === 'buffer' ? this.#file(host, ck, '.bin') : null;
    const maxAge = maxAgeHours == null ? this.maxAgeMs : maxAgeHours * 3_600_000;
    let cached = null;
    try { cached = JSON.parse(fs.readFileSync(meta, 'utf8')); } catch { /* none */ }
    const fresh = cached && (this.cacheOnly || Date.now() - cached.fetchedAt < maxAge);
    if (fresh) return type === 'buffer' ? (cached.status === 404 ? null : fs.readFileSync(bin)) : cached.body;
    if (this.cacheOnly) throw new CacheMiss(`not in cache: ${url}`);

    return this.#queued(host, async () => {
      let lastErr;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt));
        let res;
        try {
          res = await fetch(url, { method, body, headers: { 'User-Agent': UA, ...headers }, redirect: 'follow' });
        } catch (err) { lastErr = err; continue; }
        this.counts[host] = (this.counts[host] || 0) + 1;
        if (res.status === 404 && allow404) {
          fs.writeFileSync(meta, JSON.stringify({ url, status: 404, fetchedAt: Date.now(), body: null }));
          return null;
        }
        if (res.status === 429 || res.status >= 500) { lastErr = new Error(`HTTP ${res.status} for ${url}`); continue; }
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        if (type === 'buffer') {
          const buf = Buffer.from(await res.arrayBuffer());
          fs.writeFileSync(bin, buf);
          fs.writeFileSync(meta, JSON.stringify({ url, status: res.status, fetchedAt: Date.now(), bytes: buf.length }));
          return buf;
        }
        const out = type === 'json' ? await res.json() : await res.text();
        fs.writeFileSync(meta, JSON.stringify({ url, status: res.status, fetchedAt: Date.now(), body: out }));
        return out;
      }
      if (cached) { this.log(`using stale cache for ${url} (${lastErr?.message})`); return type === 'buffer' ? fs.readFileSync(bin) : cached.body; }
      throw lastErr;
    });
  }
}

// Small worker pool: run fn over items with at most n in flight.
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  });
  await Promise.all(workers);
  return out;
}
