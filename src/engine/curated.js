// The curated catalog behind simple mode: a signed list of verified apps with
// pinned recipes per OS (format: docs/CATALOG_FORMAT.md). It is read from the
// copy bundled with the app, or from a newer signed copy fetched from
// settings.catalogUrl. A catalog whose signature doesn't verify is ignored.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function catalogDirs(override) {
  if (override) return [override];
  return [
    path.join(HERE, '..', '..', 'catalog'),
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'catalog'),
  ];
}

// The main key signs every catalog. The backup key is kept offline and only
// used if the main key is lost or leaked; the app accepts either.
export const KEY_FILES = ['catalog-key.pub.pem', 'catalog-key-backup.pub.pem'];

export function readPublicKeys(dir) {
  const keys = [];
  for (const f of KEY_FILES) {
    try { keys.push(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { /* not there */ }
  }
  return keys;
}

// pubPem: one PEM or a list; true when any of them made the signature.
export function verifySignature(bytes, sigBase64, pubPem) {
  for (const pem of [].concat(pubPem || [])) {
    try {
      if (crypto.verify(null, Buffer.from(bytes), crypto.createPublicKey(pem), Buffer.from(String(sigBase64).trim(), 'base64'))) return true;
    } catch { /* next key */ }
  }
  return false;
}

function readSigned(dir, pubPem) {
  try {
    const bytes = fs.readFileSync(path.join(dir, 'curated.json'));
    const sig = fs.readFileSync(path.join(dir, 'curated.json.sig'), 'utf8');
    if (!verifySignature(bytes, sig, pubPem)) return { error: 'signature does not match' };
    const cat = JSON.parse(bytes.toString('utf8'));
    if (cat.schema !== 1 || !Array.isArray(cat.apps)) return { error: 'unknown catalog format' };
    return { catalog: cat };
  } catch (err) {
    return { error: err.code === 'ENOENT' ? 'no catalog' : err.message };
  }
}

export class Curated {
  constructor({ cacheDir, catalogDir = null, fetchImpl = globalThis.fetch } = {}) {
    this.cacheDir = path.join(cacheDir, 'curated');
    this.catalogDir = catalogDir;
    this.fetch = fetchImpl;
    this.current = null;
    this.tasks = [];
    this.source = null;
    this.error = null;
  }

  // Keys come from the bundled catalog folder only, never from the fetched copy.
  #pubKey() {
    for (const d of catalogDirs(this.catalogDir)) {
      const keys = readPublicKeys(d);
      if (keys.length) return keys;
    }
    return null;
  }

  // Bundled copy, or the newer of bundled and the last fetched remote copy.
  load() {
    for (const d of catalogDirs(this.catalogDir)) {
      try { this.tasks = JSON.parse(fs.readFileSync(path.join(d, 'tasks.json'), 'utf8')).tasks; break; } catch { /* next */ }
    }
    const pub = this.#pubKey();
    if (!pub) { this.error = 'no catalog key'; return null; }
    let best = null;
    for (const d of catalogDirs(this.catalogDir)) {
      const r = readSigned(d, pub);
      if (r.catalog) { best = { catalog: r.catalog, source: 'bundled' }; break; }
      this.error = r.error;
    }
    const remote = readSigned(this.cacheDir, pub);
    if (remote.catalog && (!best || Date.parse(remote.catalog.generatedAt) > Date.parse(best.catalog.generatedAt))) {
      best = { catalog: remote.catalog, source: 'remote' };
    }
    this.current = best?.catalog || null;
    this.source = best?.source || null;
    if (best) this.error = null;
    this.byId = new Map((this.current?.apps || []).map((a) => [a.id, a]));
    return this.current;
  }

  // Fetch a newer catalog; keep it only if its signature verifies.
  async refresh(url) {
    if (!url) return false;
    const pub = this.#pubKey();
    const get = async (u) => {
      const res = await this.fetch(u, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`catalog ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    };
    const [bytes, sig] = await Promise.all([get(url), get(url + '.sig')]);
    if (!verifySignature(bytes, sig.toString('utf8'), pub)) throw new Error('The downloaded catalog is not signed by the store');
    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.writeFileSync(path.join(this.cacheDir, 'curated.json.sig'), sig);
    fs.writeFileSync(path.join(this.cacheDir, 'curated.json'), bytes);
    this.load();
    return true;
  }

  get(id) {
    return this.byId?.get(String(id).toLowerCase()) || null;
  }
}

export function osKey(plat) {
  return plat.os === 'windows' ? 'windows' : plat.os === 'mac' ? 'mac' : 'linux';
}

// What this computer can do with an app: install it (pinned), and whether
// that install was checked on this OS (a capped or partial verification run
// leaves some apps unchecked; they count as not checked yet, not as failed).
export function platformStatus(cat, app, os) {
  const p = app.platforms?.[os];
  if (!p?.recipe) return { available: false, verified: false, checked: false };
  const checked = p.verified?.ok === true || p.verified?.ok === false;
  return { available: true, verified: p.verified?.ok === true, checked, source: p.source, version: p.recipe.version };
}

// Simple mode shows an app when it has a recipe for this OS, unless its
// install check on this OS failed. Unchecked apps carry a "not yet verified" badge.
export function shownHere(cat, app, os) {
  const s = platformStatus(cat, app, os);
  return s.available && (!s.checked || s.verified);
}

const FILLER = new Set(['my', 'me', 'the', 'an', 'to', 'and', 'or', 'of', 'in', 'on', 'for', 'with', 'want', 'how', 'can', 'do', 'some', 'into', 'from', 'it', 'is',
  '我想', '我要', '想要', '怎么', '如何', '一个', '一下', '可以', '把', '用']);

// "I want to turn a PDF into Word": match tasks by keyword, then apps by name,
// summary and task. Works offline; Chinese needs no word splitting because
// keywords are matched as substrings both ways.
export function matchQuery(query, tasks, apps) {
  const q = String(query || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!q) return { tasks: [], apps: [] };
  const words = q.split(/[\s,，。.!?？！]+/).filter((w) => w.length > 1 && !FILLER.has(w));
  // English words match at a word start ("photo" finds "photos", "my" not "army").
  const ascii = /^[\x00-\x7f]+$/;
  const within = (t, w) => (ascii.test(w) ? new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t) : t.includes(w));
  const hit = (text) => {
    const t = String(text || '').toLowerCase();
    if (!t) return 0;
    let s = 0;
    if (t.length > 1 && within(q, t)) s += 3;
    if (q.length > 1 && within(t, q)) s += 3;
    for (const w of words) if (within(t, w)) s += 1;
    return s;
  };
  const taskScores = tasks.map((t) => ({
    t, s: Math.max(hit(t.zh), hit(t.en)) * 2 + (t.keywords || []).reduce((n, k) => n + hit(k), 0),
  })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  const topTasks = new Map(taskScores.slice(0, 3).map((x, i) => [x.t.id, 3 - i]));
  const appScores = apps.map((a) => {
    let s = hit(a.name) * 4 + hit(a.name_zh) * 4 + hit(a.summary) + hit(a.summary_zh);
    for (const id of a.tasks || []) s += (topTasks.get(id) || 0) * 2;
    return { a, s: s + (a.score || 0) };
  }).filter((x) => x.s >= 1).sort((a, b) => b.s - a.s);
  return { tasks: taskScores.slice(0, 3).map((x) => x.t.id), apps: appScores.slice(0, 12).map((x) => x.a.id) };
}
