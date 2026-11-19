// GitHub client with an ETag disk cache.
//
// Unauthenticated clients get 60 API calls an hour. A probe costs three, file
// contents come from raw.githubusercontent.com (not API-limited), and a cached
// response that comes back 304 does not count against the limit.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';

export class GitHubError extends Error {
  constructor(message, { status, rateLimited = false, reset = null } = {}) {
    super(message);
    this.status = status;
    this.rateLimited = rateLimited;
    this.reset = reset;
  }
}

export class GitHub {
  constructor({ cacheDir, token = null, userAgent = 'awesome-app-store', fetchImpl = globalThis.fetch } = {}) {
    this.cacheDir = cacheDir ? path.join(cacheDir, 'github') : null;
    this.token = token;
    this.userAgent = userAgent;
    this.fetch = fetchImpl;
    this.rate = { remaining: null, limit: null, reset: null };   // the "core" budget app pages use
    this.rates = {};                                              // every budget, by resource (core, search, …)
    this.refreshing = new Set();
    if (this.cacheDir) fs.mkdirSync(this.cacheDir, { recursive: true });
  }

  #cacheFile(key) {
    return this.cacheDir && path.join(this.cacheDir, crypto.createHash('sha1').update(key).digest('hex') + '.json');
  }

  #readCache(key) {
    const f = this.#cacheFile(key);
    if (!f) return null;
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
  }

  #writeCache(key, entry) {
    const f = this.#cacheFile(key);
    if (!f) return;
    const tmp = f + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(entry));
    fs.renameSync(tmp, f);
  }

  // Fresh cache → served. Stale but under a day old → served at once and
  // revalidated in the background, so a repeat visit never waits on GitHub.
  async #get(url, opts = {}) {
    const { accept = 'application/vnd.github+json', ttl = 600 } = opts;
    const key = accept + ' ' + url;
    const cached = this.#readCache(key);
    const age = cached ? Date.now() - cached.fetchedAt : Infinity;
    if (age < ttl * 1000) return cached.body;
    if (age < 86_400_000 && !opts.revalidate) {
      if (!this.refreshing.has(key)) {
        this.refreshing.add(key);
        this.#fetch(url, key, cached, opts).catch(() => {}).finally(() => this.refreshing.delete(key));
      }
      return cached.body;
    }
    return this.#fetch(url, key, cached, opts);
  }

  async #fetch(url, key, cached, { accept = 'application/vnd.github+json', api = true, allow404 = false } = {}) {

    const headers = { 'User-Agent': this.userAgent, Accept: accept };
    if (api) headers['X-GitHub-Api-Version'] = '2022-11-28';
    if (api && this.token) headers.Authorization = `Bearer ${this.token}`;
    if (cached?.etag) headers['If-None-Match'] = cached.etag;

    let res;
    try {
      res = await this.fetch(url, { headers });
    } catch (err) {
      if (cached) return cached.body;           // offline: serve stale
      throw new GitHubError(`Cannot reach GitHub (${err.cause?.code || err.message})`, { status: 0 });
    }
    if (api) this.#noteRate(res.headers);

    if (res.status === 304 && cached) {
      cached.fetchedAt = Date.now();
      this.#writeCache(key, cached);
      return cached.body;
    }
    if (res.status === 404 && allow404) {
      this.#writeCache(key, { etag: null, fetchedAt: Date.now(), body: null });
      return null;
    }
    if (!res.ok) {
      const limited = (res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0';
      if (limited) {
        if (cached) return cached.body;
        const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000 || null;
        throw new GitHubError('GitHub rate limit reached. Add a token in Settings, or wait.', { status: res.status, rateLimited: true, reset });
      }
      let detail = '';
      try { detail = (await res.json()).message || ''; } catch { /* not json */ }
      throw new GitHubError(`GitHub ${res.status}${detail ? ': ' + detail : ''} (${url.replace(API, '')})`, { status: res.status });
    }
    const body = accept.includes('json') ? await res.json() : await res.text();
    this.#writeCache(key, { etag: res.headers.get('etag'), fetchedAt: Date.now(), body });
    return body;
  }

  // Search has its own budget (10 a minute without a token); don't let it
  // overwrite the hourly one shown to the user.
  #noteRate(h) {
    const remaining = h.get('x-ratelimit-remaining');
    if (remaining == null) return;
    const r = {
      remaining: Number(remaining),
      limit: Number(h.get('x-ratelimit-limit')),
      reset: Number(h.get('x-ratelimit-reset')) * 1000,
      authenticated: Boolean(this.token),
    };
    const resource = h.get('x-ratelimit-resource') || 'core';
    this.rates[resource] = r;
    if (resource === 'core') this.rate = r;
  }

  // Search results carry the full repo object, so opening one needn't ask again.
  seedRepo(r) {
    const key = `application/vnd.github+json ${API}/repos/${r.owner.login}/${r.name}`;
    const cached = this.#readCache(key);
    if (cached && Date.now() - cached.fetchedAt < 86_400_000) return;
    this.#writeCache(key, { etag: null, fetchedAt: Date.now(), body: r });
  }

  repo(owner, repo, o = {}) {
    return this.#get(`${API}/repos/${owner}/${repo}`, o);
  }

  contents(owner, repo, ref, dir = '', o = {}) {
    const p = dir ? '/' + dir.split('/').map(encodeURIComponent).join('/') : '';
    return this.#get(`${API}/repos/${owner}/${repo}/contents${p}?ref=${encodeURIComponent(ref)}`, { ...o, allow404: true });
  }

  releases(owner, repo, perPage = 6, o = {}) {
    return this.#get(`${API}/repos/${owner}/${repo}/releases?per_page=${perPage}`, { ...o, allow404: true });
  }

  search(query, { page = 1, perPage = 24, sort = 'stars' } = {}) {
    const q = encodeURIComponent(`${query} archived:false`);
    return this.#get(`${API}/search/repositories?q=${q}&sort=${sort}&order=desc&per_page=${perPage}&page=${page}`, { ttl: 1800 });
  }

  // File contents from the CDN; returns null when the file does not exist.
  raw(owner, repo, ref, file, { ttl = 3600, revalidate = false } = {}) {
    const p = file.split('/').map(encodeURIComponent).join('/');
    return this.#get(`${RAW}/${owner}/${repo}/${encodeURIComponent(ref)}/${p}`, { accept: 'text/plain', ttl, revalidate, api: false, allow404: true });
  }

  // Plain HTTPS JSON (PyPI, npm registry) through the same cache.
  json(url, { ttl = 3600 } = {}) {
    return this.#get(url, { accept: 'application/json', ttl, api: false, allow404: true });
  }
}

export function parseRepoRef(input) {
  if (!input) return null;
  const s = String(input).trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i) || s.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}
