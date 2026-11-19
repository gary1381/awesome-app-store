// Data sources: Flathub, Homebrew casks, Scoop buckets, awesome lists, Repology.
// Each loader returns plain records; join.js groups them into apps.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseAwesomeList } from '../../../src/engine/catalog.js';
import { pool } from './fetch.js';
import { githubOf, isChinese } from './text.js';

// --- Flathub -----------------------------------------------------------------

export async function loadFlathub(f, { top = 500, log = () => {} } = {}) {
  const hits = [];
  for (let page = 1; hits.length < top * 1.2 && page <= 12; page++) {
    const d = await f.get(`https://flathub.org/api/v2/collection/popular?page=${page}&per_page=100`);
    if (!d?.hits?.length) break;
    hits.push(...d.hits.filter((h) => !h.type || h.type === 'desktop-application'));
  }
  hits.sort((a, b) => (b.installs_last_month || 0) - (a.installs_last_month || 0));
  const picked = hits.slice(0, top);
  log(`flathub: ${picked.length} apps; reading appstream (en + zh-Hans)`);
  return pool(picked, 3, async (h) => {
    const id = h.app_id;
    const [en, zh] = await Promise.all([
      f.get(`https://flathub.org/api/v2/appstream/${encodeURIComponent(id)}`).catch(() => null),
      f.get(`https://flathub.org/api/v2/appstream/${encodeURIComponent(id)}?locale=zh-Hans`).catch(() => null),
    ]);
    const urls = en?.urls || {};
    const releases = (en?.releases || []).map((r) => Number(r.timestamp) * 1000).filter(Number.isFinite).sort((a, b) => b - a);
    const shots = (en?.screenshots || []).map((s) => pickShot(s.sizes)).filter(Boolean).slice(0, 4);
    const summary = en?.summary || h.summary || '';
    const name = en?.name || h.name;
    return {
      source: 'flathub',
      appId: id,
      name,
      summary,
      name_zh: isChinese(zh?.name, name) ? zh.name.trim() : null,
      summary_zh: isChinese(zh?.summary, summary) ? zh.summary.trim() : null,
      installs: h.installs_last_month || 0,
      free: h.is_free_license === true || (h.is_free_license == null && freeSpdx(h.project_license)),
      license: h.project_license || en?.project_license || null,
      categories: [...new Set([...(en?.categories || []), ...(h.main_categories ? [].concat(h.main_categories) : [])])],
      icon: h.icon || en?.icon || null,
      screenshots: shots,
      homepage: urls.homepage || null,
      vcs: urls.vcs_browser || null,
      github: githubOf(urls.vcs_browser) || githubOf(urls.homepage) || githubOf(urls.bugtracker),
      lastRelease: releases[0] || null,
      firstRelease: releases.at(-1) || null,
      eol: Boolean(en?.is_eol),
    };
  });
}

function pickShot(sizes = []) {
  const ok = sizes.filter((s) => /^https:/.test(s.src));
  // a mid-size image: big enough to read, small enough for a card
  ok.sort((a, b) => Math.abs(Number(a.width) - 1000) - Math.abs(Number(b.width) - 1000));
  return ok[0]?.src || null;
}

export function freeSpdx(lic) {
  return Boolean(lic) && !/proprietary|LicenseRef/i.test(lic);
}

// --- Homebrew ------------------------------------------------------------------

export async function loadHomebrew(f) {
  const casks = await f.get('https://formulae.brew.sh/api/cask.json');
  const an = await f.get('https://formulae.brew.sh/api/analytics/cask-install/30d.json').catch(() => null);
  const installs = new Map((an?.items || []).map((i) => [i.cask, Number(String(i.count).replace(/,/g, '')) || 0]));
  return {
    analyticsDays: an ? `${an.start_date}..${an.end_date}` : null,
    casks: casks.map((c) => ({
      source: 'homebrew',
      token: c.token,
      name: c.name?.[0] || c.token,
      summary: c.desc || '',
      homepage: c.homepage || null,
      github: githubOf(c.url) || githubOf(c.homepage),
      installs: installs.get(c.token) || installs.get(c.full_token) || 0,
      app: c.artifacts?.some((a) => a.app),
      cask: c,
    })),
  };
}

// --- Scoop ---------------------------------------------------------------------

export async function loadScoop(f, cacheDir, { buckets = ['Extras', 'Main'] } = {}) {
  const out = [];
  for (const b of buckets) {
    const buf = await f.get(`https://codeload.github.com/ScoopInstaller/${b}/tar.gz/master`, { type: 'buffer' });
    // unpacked into its own empty folder; we only ever read the JSON in it
    const dir = path.join(cacheDir, 'scoop', b.toLowerCase());
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const tgz = path.join(cacheDir, 'scoop', `${b.toLowerCase()}.tar.gz`);
    fs.writeFileSync(tgz, buf);
    execFileSync('tar', ['-xzf', tgz, '-C', dir, '--wildcards', '*/bucket/*.json'], { stdio: 'ignore' });
    const bucketDir = path.join(dir, fs.readdirSync(dir)[0], 'bucket');
    for (const file of fs.readdirSync(bucketDir)) {
      if (!file.endsWith('.json')) continue;
      let m;
      try { m = JSON.parse(fs.readFileSync(path.join(bucketDir, file), 'utf8').replace(/^﻿/, '')); } catch { continue; }
      const name = file.replace(/\.json$/, '');
      const a64 = m.architecture?.['64bit'] || {};
      const url = [].concat(a64.url ?? m.url ?? [])[0];
      const shortcuts = a64.shortcuts || m.shortcuts || [];
      out.push({
        source: 'scoop',
        bucket: b.toLowerCase(),
        token: name,
        name: shortcuts[0]?.[1] || name,
        summary: m.description || '',
        homepage: m.homepage || null,
        license: typeof m.license === 'string' ? m.license : m.license?.identifier || null,
        github: githubOf(m.checkver?.github) || githubOf(m.homepage) || githubOf(url),
        gui: shortcuts.length > 0,
        manifest: m,
      });
    }
  }
  return out;
}

// --- awesome lists -------------------------------------------------------------

export const AWESOME_LISTS = ['luong-komorebi/Awesome-Linux-Software', 'jaywcjlove/awesome-mac', '0PandaDEV/awesome-windows'];

export async function loadAwesome(f, lists = AWESOME_LISTS, { log = () => {} } = {}) {
  const items = [];
  const used = [];
  for (const full of lists) {
    const [owner, repo] = full.split('/');
    let md = null;
    for (const file of ['README.md', 'readme.md', 'README.markdown']) {
      md = await f.get(`https://raw.githubusercontent.com/${owner}/${repo}/HEAD/${file}`, { type: 'text' }).catch(() => null);
      if (md) break;
    }
    if (!md) { log(`awesome: ${full} not found, skipped`); continue; }
    used.push(full);
    for (const s of parseAwesomeList(md, { self: full })) {
      for (const it of s.items) {
        if (it.list) continue;
        items.push({ source: 'awesome', list: full, section: s.title, github: `${it.owner}/${it.repo}`.toLowerCase(), name: it.name, summary: it.description });
      }
    }
  }
  return { lists: used, items };
}

// --- Repology ------------------------------------------------------------------

// Number of distinct repositories (distros, package managers) shipping it.
export async function repologyRepos(f, names) {
  for (const n of names) {
    const d = await f.get(`https://repology.org/api/v1/project/${encodeURIComponent(n)}`, { maxAgeHours: 24 * 7 }).catch(() => null);
    if (Array.isArray(d) && d.length) return { name: n, repos: new Set(d.map((p) => p.repo)).size };
  }
  return { name: null, repos: 0 };
}
