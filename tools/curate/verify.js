#!/usr/bin/env node
// Verify the catalog's pinned recipes on this OS: install each one with the
// store's own Installer into a throwaway AAS_HOME, record the smoke check,
// delete the install.
//
//   node tools/curate/verify.js [options]
//
//   --catalog FILE      catalog to verify (catalog/curated.json)
//   --limit N           verify at most N apps
//   --ids a,b           only these app ids
//   --max-mb N          skip an app whose downloads are bigger than N MB (400)
//   --max-total-gb N    stop downloading after N GB in total (3)
//   --results FILE      also write the raw results here (CI merges them later)
//   --no-apply          only write --results; leave the catalog alone
//   --no-sign           apply to the catalog but do not re-sign it
//   --no-fallback       on Linux, do not try older releases when the newest needs a newer glibc
//   --mark-checked      set verification.<os> even when caps left apps unchecked
//
// Order: the best app of every task first, then the second of every task, and
// so on, so a capped run still covers every shelf.
//
// verification.<os> is set only when the run reached every app with a recipe
// for this OS (none left out by --ids, --limit, the total cap or an unknown
// size): the app then hides apps that were not verified, so a capped run must
// not hide the ones it never reached (--mark-checked overrides this). An app
// over the per-app size cap is never verified, so it is hidden once set.
//
// Linux: a build that needs a newer glibc than this computer has fails here
// (Installer.prove runs ldd). The newest older release whose build works is
// then tried, and if one passes it replaces the recipe, with `heldBack` naming
// the release it stands in for; the next build keeps it until upstream ships
// a newer release.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Installer } from '../../src/engine/installer.js';
import { GitHub } from '../../src/engine/github.js';
import { probe } from '../../src/engine/probe.js';
import { Paths } from '../../src/engine/paths.js';
import { Settings } from '../../src/engine/library.js';
import { detectTools } from '../../src/engine/tools.js';
import { currentPlatform } from '../../src/engine/platform.js';
import { readCatalog, writeCatalog, applyResults, rescore } from './lib/catalog.js';
import { recipeFingerprint, olderLinuxRecipes } from './lib/recipes.js';
import { token } from './lib/github.js';
import { UA, DEFAULT_CACHE } from './lib/fetch.js';
import { signCatalogFile, CATALOG } from './sign.js';

const log = (...m) => console.error('[verify]', ...m);
const iso = (t = Date.now()) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const MB = 1e6;

export function verifyOrder(apps, osName) {
  const mine = apps.filter((a) => a.platforms?.[osName]);
  const byTask = new Map();
  for (const a of [...mine].sort((x, y) => y.score - x.score)) {
    for (const t of a.tasks) { if (!byTask.has(t)) byTask.set(t, []); byTask.get(t).push(a); }
  }
  const order = [], seen = new Set();
  for (let rank = 0; order.length < mine.length; rank++) {
    let any = false;
    for (const list of byTask.values()) {
      const a = list[rank];
      if (!a) continue;
      any = true;
      if (!seen.has(a.id)) { seen.add(a.id); order.push(a); }
    }
    if (!any) break;
  }
  for (const a of mine) if (!seen.has(a.id)) order.push(a);
  return order;
}

// Download size from the recipe, else from a HEAD request.
async function downloadBytes(recipe) {
  let total = 0;
  for (const s of recipe.steps.filter((x) => x.type === 'download')) {
    if (s.size) { total += s.size; continue; }
    try {
      const res = await fetch(s.url, { method: 'HEAD', redirect: 'follow', headers: { 'User-Agent': UA } });
      const n = Number(res.headers.get('content-length'));
      if (!res.ok || !n) return null;
      total += n;
    } catch { return null; }
  }
  return total;
}

export async function verify(o) {
  const osName = currentPlatform().os;
  const cat = readCatalog(o.catalog);
  if (!cat) throw new Error(`Cannot read ${o.catalog}`);
  const startedAt = iso();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aas-verify-'));
  const paths = new Paths(root).ensure();
  const settings = new Settings(paths.settings);
  settings.set({ cpuCores: 2 });
  const installer = new Installer({ paths, gh: null, tools: detectTools(paths), settings });

  const all = verifyOrder(cat.apps, osName);
  let order = all;
  if (o.ids) order = order.filter((a) => o.ids.includes(a.id));
  if (o.limit) order = order.slice(0, o.limit);
  const results = {}, skipped = [];
  let downloaded = 0, ok = 0, failed = 0, heldBack = 0;
  let gh = null;
  log(`${osName}: ${order.length} apps to try; caps ${o.maxMb} MB each, ${o.maxTotalGb} GB in total; home ${root}`);

  // Size caps first; null when the recipe may be downloaded.
  async function overCap(recipe) {
    const size = await downloadBytes(recipe);
    if (size == null) return { why: 'download size unknown' };
    if (size > o.maxMb * MB) return { why: `download ${Math.round(size / MB)} MB > ${o.maxMb} MB cap` };
    if (downloaded + size > o.maxTotalGb * 1e9) return { why: `total cap ${o.maxTotalGb} GB reached` };
    return { size };
  }

  async function tryInstall(a, recipe, size) {
    const [owner, repo] = a.id.split('/');
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15 * 60_000);
    let got = 0;
    const t0 = Date.now();
    let verified;
    try {
      const r = await installer.install({
        facts: { owner, repo, id: a.id },
        candidate: { recipe, pinned: true },
        onEvent: (e) => { if (e.type === 'progress') got = Math.max(got, e.received); },
        signal: ac.signal,
      });
      verified = { ok: Boolean(r.verified.ok), at: iso(r.verified.at), check: r.verified.check, output: String(r.verified.output || '').slice(0, 160) };
    } catch (err) {
      verified = { ok: false, at: iso(), check: 'install', output: err.message.split('\n')[0].slice(0, 160) };
    } finally {
      clearTimeout(timer);
      await fsp.rm(paths.app(a.id).dir, { recursive: true, force: true });
      await fsp.rm(paths.app(a.id).dir + '.prev', { recursive: true, force: true });
    }
    downloaded += got || size;
    return { verified, seconds: Math.round((Date.now() - t0) / 1000), bytes: got || size };
  }

  // The newest older release whose Linux build works on this computer.
  async function olderBuild(a, failedPlatform, why) {
    let older;
    try {
      gh ||= new GitHub({ cacheDir: path.join(DEFAULT_CACHE, 'engine'), token: token(), userAgent: UA });
      const [owner, repo] = a.github.split('/');
      older = await olderLinuxRecipes(await probe(gh, owner, repo), a.id, { gh, kind: a.kind, max: 3 });
    } catch (err) {
      log(`    ${a.id}: cannot list older releases (${err.message.split('\n')[0]})`);
      return null;
    }
    for (const plat of older) {
      const cap = await overCap(plat.recipe);
      if (cap.why) { log(`    ${a.id} ${plat.recipe.version}: skip (${cap.why})`); continue; }
      const t = await tryInstall(a, plat.recipe, cap.size);
      log(`    ${a.id} ${plat.recipe.version}: ${t.verified.ok ? 'ok' : `FAIL ${t.verified.output}`}`);
      if (t.verified.ok) {
        return { ...plat, verified: t.verified, heldBack: { version: failedPlatform.recipe.version, fingerprint: recipeFingerprint(failedPlatform.recipe), why: why.output } };
      }
      if (!/needs GLIBC_/.test(t.verified.output)) break;      // broken for another reason
    }
    return null;
  }

  for (const [i, a] of order.entries()) {
    const p = a.platforms[osName];
    const recipe = p.recipe;
    const cap = await overCap(recipe);
    if (cap.why) { skipped.push({ id: a.id, reason: cap.why }); continue; }
    const t = await tryInstall(a, recipe, cap.size);
    const { verified } = t;
    verified.ok ? ok++ : failed++;
    results[a.id] = { fingerprint: recipeFingerprint(recipe), verified, seconds: t.seconds, bytes: t.bytes };
    log(`${i + 1}/${order.length} ${verified.ok ? 'ok  ' : 'FAIL'} ${a.id} (${Math.round(t.bytes / MB)} MB, ${t.seconds} s) ${verified.ok ? '' : verified.output}`);
    // too new for this glibc: look for an older release that runs here
    if (!verified.ok && osName === 'linux' && o.fallback && a.github && p.source === 'github-release' && /needs GLIBC_/.test(verified.output)) {
      const rep = await olderBuild(a, p, verified);
      if (rep) { results[a.id].replacement = rep; heldBack++; }
    }
  }
  await fsp.rm(root, { recursive: true, force: true });

  // complete: every app was reached (an app over the per-app size cap stays unverified for good)
  const complete = !o.ids && !o.limit && order.length === all.length && !skipped.some((x) => /total cap|size unknown/.test(x.reason));
  const res = { os: osName, at: startedAt, finishedAt: iso(), complete, downloadedBytes: downloaded, counts: { ok, failed, heldBack, skipped: skipped.length }, results, skipped };
  if (o.results) fs.writeFileSync(o.results, JSON.stringify(res, null, 2));
  // the last run per OS, for tools/curate/report.js
  fs.mkdirSync(path.join(DEFAULT_CACHE, 'report'), { recursive: true });
  fs.writeFileSync(path.join(DEFAULT_CACHE, 'report', `verify-${osName}.json`), JSON.stringify(res, null, 2));
  if (o.apply) {
    applyResults(cat, res, { markChecked: o.markChecked });
    if (!complete && !o.markChecked) log(`${osName}: not every app was checked, so verification.${osName} stays ${cat.verification[osName] || 'null'} (--mark-checked sets it)`);
    rescore(cat);
    cat.apps.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
    writeCatalog(o.catalog, cat);
    if (o.sign) signCatalogFile(o.catalog);
  }
  log(`${osName}: ok ${ok}, failed ${failed} (${heldBack} replaced by an older release), skipped ${skipped.length}; downloaded ${(downloaded / 1e9).toFixed(2)} GB`);
  return res;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { values: v } = parseArgs({
    options: {
      catalog: { type: 'string' }, limit: { type: 'string' }, ids: { type: 'string' }, 'max-mb': { type: 'string' },
      'max-total-gb': { type: 'string' }, results: { type: 'string' }, 'no-apply': { type: 'boolean' }, 'no-sign': { type: 'boolean' },
      'no-fallback': { type: 'boolean' }, 'mark-checked': { type: 'boolean' },
    },
  });
  await verify({
    catalog: v.catalog ? path.resolve(v.catalog) : CATALOG,
    limit: v.limit ? Number(v.limit) : 0,
    ids: v.ids ? v.ids.split(',') : null,
    maxMb: Number(v['max-mb'] || 400),
    maxTotalGb: Number(v['max-total-gb'] || 3),
    results: v.results ? path.resolve(v.results) : null,
    apply: !v['no-apply'],
    sign: !v['no-sign'],
    fallback: !v['no-fallback'],
    markChecked: Boolean(v['mark-checked']),
  });
}
