#!/usr/bin/env node
// Build the curated catalog: collect → join → signals → gates → score →
// select → pinned recipes → Chinese text → agent verbs → catalog/curated.json → sign.
//
//   GITHUB_TOKEN=… node tools/curate/build.js [options]
//
//   --cache-only        use cached responses only (no network)
//   --no-revalidate     keep cached GitHub answers as they are; only fetch what was never fetched
//   --flathub N         how many Flathub apps to read, by installs (500)
//   --max-apps N        about how many apps to select (200)
//   --per-task N        at most N apps listed under one task (12)
//   --min-per-task N    try to give every task at least N apps (3)
//   --probe-cap N       at most N GitHub repos probed for recipes (320; 3 REST calls each)
//   --repology-cap N    at most N apps looked up on Repology (450; 1 a second)
//   --out FILE          where to write (catalog/curated.json)
//   --no-sign           write without signing
//   --dry               stop after scoring; print the stage counts
//
// Raw responses are cached in $CURATE_CACHE (default: <tmp>/aas-curate-cache).
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { GitHub } from '../../src/engine/github.js';
import { probe } from '../../src/engine/probe.js';
import { validateRecipe } from '../../src/engine/recipe.js';
import { validateAgent } from '../../src/engine/agent.js';
import { Fetcher, DEFAULT_CACHE, UA } from './lib/fetch.js';
import { loadFlathub, loadHomebrew, loadScoop, loadAwesome, repologyRepos } from './lib/sources.js';
import { githubSignals, predictAssets, token } from './lib/github.js';
import { joinRecords } from './lib/join.js';
import { loadTasks, makeMapper } from './lib/tasks.js';
import { scoopRecipe, caskRecipe, githubRecipes, systemPlatform } from './lib/recipes.js';
import { failedGate, scoreParts, totalScore, makeScalers, usageTier, installPart, WEIGHTS, OSES, GATES } from './lib/score.js';
import { selectApps } from './lib/select.js';
import { readCatalog, writeCatalog, carryVerification } from './lib/catalog.js';
import { slug, firstSentence, daysSince } from './lib/text.js';
import { signCatalogFile, ROOT } from './sign.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const iso = (t) => (t ? new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z') : null);
const log = (...m) => console.error('[curate]', ...m);

export async function build(opts = {}) {
  const o = {
    cacheOnly: false, revalidate: true, flathub: 500, maxApps: 200, perTask: 12, minPerTask: 3, probeCap: 320, repologyCap: 450,
    out: path.join(ROOT, 'catalog', 'curated.json'), sign: true, dry: false, cache: DEFAULT_CACHE, now: Date.now(), ...opts,
  };
  const f = new Fetcher({ dir: o.cache, cacheOnly: o.cacheOnly, log });
  const tasks = loadTasks();
  const taskIds = tasks.map((t) => t.id);
  const ov = readJson(path.join(HERE, 'data', 'overrides.json'));
  const mapTasks = makeMapper(tasks, ov.taskRules || {});
  const zh = readJson(path.join(HERE, 'data', 'zh.json'));
  const excludeRe = new RegExp(ov.excludeWords.pattern, 'i');
  const verbs = loadVerbs(path.join(ROOT, 'catalog', 'agent-verbs.json'));
  const report = { generatedAt: iso(o.now), stages: {}, gates: {}, gateFailures: [], recipeMisses: {}, apiCalls: {} };

  // --- 1. collect ----------------------------------------------------------------
  const [hb, scoop, aw] = await Promise.all([loadHomebrew(f), loadScoop(f, o.cache), loadAwesome(f, undefined, { log })]);
  const flathub = await loadFlathub(f, { top: o.flathub, log });
  report.stages.sources = {
    flathub: flathub.length,
    homebrew: hb.casks.length, homebrewWithApp: hb.casks.filter((c) => c.app).length,
    scoop: scoop.length, scoopGui: scoop.filter((s) => s.gui).length,
    awesomeLists: aw.lists.length, awesomeItems: aw.items.length,
  };
  log('sources', report.stages.sources);

  // --- 2. join --------------------------------------------------------------------
  const forced = new Map(Object.entries(ov.forced || {}));
  const records = [...flathub, ...hb.casks, ...scoop, ...aw.items];
  for (const repo of forced.keys()) if (!records.some((r) => r.github === repo)) records.push({ source: 'forced', github: repo, name: repo.split('/')[1] });
  const groups = joinRecords(records);
  for (const g of groups) {
    g.forced = forced.get(g.github) || null;
    g.desktop = Boolean(g.flathub) || g.casks.some((c) => c.app) || g.scoop.some((s) => s.gui);
  }
  // candidates: desktop apps, plus awesome-list projects (judged by their release files below)
  const cands = groups.filter((g) => g.desktop || g.awesome.length || g.forced);
  report.stages.join = {
    records: records.length, groups: groups.length, candidates: cands.length,
    candidatesBySource: {
      flathub: cands.filter((g) => g.flathub).length, homebrew: cands.filter((g) => g.casks.length).length,
      scoop: cands.filter((g) => g.scoop.length).length, awesome: cands.filter((g) => g.awesome.length).length,
      github: cands.filter((g) => g.github).length,
    },
  };
  log('join', report.stages.join);

  // --- 3. GitHub signals (GraphQL, 50 repos a query) ------------------------------------
  const sigs = await githubSignals(f, cands.filter((g) => g.github).map((g) => g.github), { log });
  report.apiCalls.graphql = sigs.queries;

  // --- 4. one draft per candidate ------------------------------------------------------
  const ids = new Set();
  let apps = cands.map((g) => draft(g, sigs.get(g.github) || null)).filter(Boolean);
  report.stages.gui = apps.length;

  function draft(g, sig) {
    const fh = g.flathub;
    const cask = g.casks.find((c) => c.app) || g.casks[0] || null;
    const sc = g.scoop[0] || null;
    const awi = g.awesome[0] || null;
    const pred = predictAssets(sig);
    const kind = g.forced?.kind || (g.desktop || pred.gui ? 'gui' : null);
    if (!kind) return null;                                    // not a desktop app
    const repo = sig?.repo || null;
    const name = fh?.name || cask?.name || sc?.name || awi?.name || repo?.split('/')[1] || g.github;
    let id = repo ? repo.toLowerCase() : `app/${slug(name)}`;
    if (repo && ids.has(id)) return null;                    // two names for one (renamed) repo
    for (let n = 2, base = id; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    const lastRelease = Math.max(Date.parse(sig?.release?.publishedAt || '') || 0, fh?.lastRelease || 0) || null;
    const a = {
      id, name, kind, g, sig,
      forced: Boolean(g.forced),
      card: g.forced?.card || null,
      summary: firstSentence(fh?.summary || sig?.description || cask?.summary || sc?.summary || awi?.summary || ''),
      license: sig?.license || (fh?.free ? fh.license : null),
      flathubFree: fh ? fh.free : null,
      eol: Boolean(fh?.eol),
      since: sig?.createdAt || iso(fh?.firstRelease),
      pushedAt: sig?.pushedAt || null,
      screenshots: fh?.screenshots || [],
      icon: fh?.icon || sig?.avatar || null,
      homepage: fh?.homepage || sig?.homepage || cask?.homepage || sc?.homepage || (repo ? `https://github.com/${repo}` : null),
      github: repo,
      signals: {
        flathubInstalls: fh?.installs || 0,
        brewInstalls30d: Math.max(0, ...g.casks.map((c) => c.installs)),
        githubDownloads: sig?.downloads || 0,
        repologyRepos: 0,
        stars: sig?.stars ?? null,
        lastRelease: iso(lastRelease),
        archived: Boolean(sig?.archived),
      },
      refs: { flathub: fh?.appId || null, homebrew: cask?.token || null, scoop: sc ? `${sc.bucket}/${sc.token}` : null },
      platforms: {},
      misses: {},
      summary_zh_source: fh?.summary_zh ? 'flathub' : null,
    };
    // Windows from Scoop, Mac from Homebrew; GitHub release files as a guess until probed
    for (const s of g.scoop) {
      const r = scoopRecipe(s, id);
      if (r.ok && (kind !== 'gui' || r.kind === 'gui')) { a.platforms.windows = r.platform; break; }
      a.misses.windows ||= `scoop ${s.token}: ${r.ok ? 'no shortcut (command-line only)' : r.reason}`;
    }
    for (const c of g.casks.filter((x) => x.app)) {
      const r = caskRecipe(c, id);
      if (r.ok) { a.platforms.mac = r.platform; break; }
      a.misses.mac ||= `homebrew ${c.token}: ${r.reason}`;
    }
    // the copy already on the computer (data/overrides.json "system"), where nothing better exists
    const sys = ov.system?.[id];
    for (const [os, extra] of Object.entries(sys?.os || {})) {
      if (!a.platforms[os]) a.platforms[os] = systemPlatform(id, { names: sys.names, label: sys.label || name, kind: sys.kind || kind, paths: extra.paths });
    }
    a.predicted = {};
    if (repo) {
      if (pred.linux) a.predicted.linux = true;
      if (pred.windows && !a.platforms.windows) a.predicted.windows = true;
      if (pred.mac && !a.platforms.mac) a.predicted.mac = true;
    }
    if (!a.platforms.linux && !a.predicted.linux) a.misses.linux ||= repo ? 'no AppImage, tarball or zip in the latest GitHub release' : 'not on GitHub (Linux recipes come from GitHub releases)';
    const words = [a.summary, sig?.description, cask?.summary, sc?.summary, awi?.summary].filter(Boolean).join(' ');
    a.tasks = g.forced?.tasks || ov.tasks?.[id] || mapTasks({ name, summary: words, categories: fh?.categories || [], sections: g.awesome.map((x) => x.section) });
    const included = ov.include?.includes(id);
    a.excluded = ov.exclude?.[id] || (!included && excludeRe.test(`${name} ${words}`) ? 'vpn/proxy/crypto (excludeWords)' : null);
    a.young = !included && sig?.createdAt && daysSince(sig.createdAt, o.now) < (ov.minAgeDays?.days ?? 0) ? `repo created ${sig.createdAt.slice(0, 10)}` : null;
    return a;
  }

  // platforms for scoring: real recipes plus predicted ones (until probed)
  const withPredicted = (a) => ({ ...a.platforms, ...Object.fromEntries(Object.keys(a.predicted).map((os) => [os, { verified: null }])) });

  // --- 5. gates 1–3 (license, archived, release) ---------------------------------------
  const gate = (a) => failedGate({ ...a, platforms: withPredicted(a) }, o.now);
  for (const a of apps) a.fail = gate(a);
  const passed = (upto) => apps.filter((a) => !a.fail || GATES.indexOf(a.fail.gate) > GATES.indexOf(upto)).length;
  report.gates = Object.fromEntries(GATES.map((gname) => [gname, passed(gname)]));
  const eligible = (a) => !a.fail && a.tasks.length && !a.excluded && !a.young;

  // --- 6. Repology (maturity), for the apps that might be picked -----------------------------
  const prelim = makeScalers(apps.filter((a) => !a.fail));
  const scoreOf = (a, sc) => { a.scoreParts = scoreParts({ ...a, platforms: withPredicted(a) }, sc, o.now); a.score = totalScore(a.scoreParts); };
  for (const a of apps) scoreOf(a, prelim);
  const lookups = apps.filter((a) => eligible(a) || a.forced).sort((x, y) => y.score - x.score).slice(0, o.repologyCap);
  log(`repology: up to ${lookups.length} lookups (1 a second; cached a week)`);
  let repoQueries = 0;
  for (const a of lookups) {
    const names = [...new Set([ov.repology?.[a.id], a.github?.split('/')[1], a.g.scoop[0]?.token, a.g.casks[0]?.token, slug(a.name)]
      .filter(Boolean).map((n) => n.toLowerCase()))].slice(0, 2);
    const r = await repologyRepos(f, names).catch(() => ({ repos: 0 }));
    repoQueries++;
    a.signals.repologyRepos = r.repos;
  }

  // --- 7. score -------------------------------------------------------------------------
  const scalers = makeScalers(apps.filter((a) => !a.fail));
  for (const a of apps) scoreOf(a, scalers);
  apps.sort((x, y) => y.score - x.score);

  report.stages.eligible = apps.filter(eligible).length;
  report.stages.excluded = apps.filter((a) => !a.fail && a.excluded).map((a) => `${a.id} (${a.excluded})`);
  report.stages.noTask = apps.filter((a) => !a.fail && !a.excluded && !a.tasks.length).length;
  report.stages.young = apps.filter((a) => !a.fail && !a.excluded && a.tasks.length && a.young).map((a) => `${a.id} (${a.young})`);
  if (o.dry) return { report, apps };

  // --- 8. select, probing GitHub for real recipes as apps get picked --------------------------
  const gh = new GitHub({ cacheDir: path.join(o.cache, 'engine'), token: token(), userAgent: UA, fetchImpl: countingFetch(report, o.cacheOnly, o.revalidate) });
  let probes = 0;
  const probed = new Set();
  let chosen = [];
  for (let round = 1; round <= 8; round++) {
    const pool = apps.filter((a) => eligible(a) || (a.forced && !a.fail));
    ({ chosen } = selectApps(pool, taskIds, { perTask: o.perTask, minPerTask: o.minPerTask, maxApps: o.maxApps }));
    const need = chosen.map((c) => c.app).filter((a) => a.github && !probed.has(a.id));
    if (!need.length || probes >= o.probeCap) break;
    log(`round ${round}: ${chosen.length} picked, probing ${Math.min(need.length, o.probeCap - probes)} GitHub repos`);
    for (const a of need) {
      if (probes >= o.probeCap) break;
      probed.add(a.id);
      probes++;
      await probeApp(a);
      a.fail = gate(a);
      scoreOf(a, scalers);
    }
    apps.sort((x, y) => y.score - x.score);
  }
  report.apiCalls.probes = probes;

  async function probeApp(a) {
    let facts;
    try {
      const [owner, repo] = a.github.split('/');
      facts = await probe(gh, owner, repo);
    } catch (err) {
      a.misses.linux = `probe failed: ${err.message.split('\n')[0]}`;
      a.predicted = {};
      return;
    }
    const r = await githubRecipes(facts, a.id, { gh, tools: {}, kind: a.kind });
    for (const os of OSES) {
      if (a.platforms[os] && a.platforms[os].source !== 'system') continue;   // Scoop / Homebrew already gave one
      if (r[os].ok) a.platforms[os] = r[os].platform;
      else a.misses[os] = r[os].reason;
    }
    a.predicted = {};
  }

  // Unprobed guesses never reach the catalog.
  for (const a of apps) a.predicted = {};
  for (const a of apps) { a.fail = gate(a); scoreOf(a, scalers); }
  apps.sort((x, y) => y.score - x.score);
  const finalPool = apps.filter((a) => eligible(a) || (a.forced && !a.fail));
  ({ chosen } = selectApps(finalPool, taskIds, { perTask: o.perTask, minPerTask: o.minPerTask, maxApps: o.maxApps }));
  report.gates = Object.fromEntries(GATES.map((gname) => [gname, passed(gname)]));
  report.gateFailures = Object.fromEntries(GATES.map((gname) => [gname, apps.filter((a) => a.fail?.gate === gname).length]));
  report.gateExamples = Object.fromEntries(GATES.map((gname) => [gname, apps.filter((a) => a.fail?.gate === gname).slice(0, 12).map((a) => `${a.id}: ${a.fail.why}`)]));
  report.stages.eligibleFinal = finalPool.length;

  // --- 9. catalog entries -------------------------------------------------------------------
  const previous = readCatalog(o.out);
  const out = chosen.map(({ app, tasks: t }) => entry(app, t));
  out.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
  addNotes(out, taskIds, zh, log);
  const kept = carryVerification(out, previous);
  for (const a of out) { a.scoreParts.install = installPart(a.platforms); a.score = totalScore(a.scoreParts); }
  out.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
  for (const a of out) for (const os of OSES) {
    const r = a.platforms[os]?.recipe;
    const errs = r ? validateRecipe(r, { pinned: true }) : [];
    if (errs.length) throw new Error(`${a.id} ${os}: invalid recipe: ${errs.join('; ')}`);
  }

  const verification = { linux: null, windows: null, mac: null };
  for (const os of OSES) if (out.some((a) => a.platforms[os]?.verified)) verification[os] = previous?.verification?.[os] || null;
  const catalog = {
    schema: 1,
    generatedAt: iso(o.now),
    verification,
    sources: { flathub: flathub.length, homebrew: hb.casks.length, scoop: scoop.length, awesome: aw.lists.length, github: sigs.size, repology: repoQueries },
    weights: WEIGHTS,
    apps: out,
  };
  writeCatalog(o.out, catalog);
  if (o.sign) signCatalogFile(o.out);

  // --- 10. report (for docs/CURATION.md) ----------------------------------------------------------
  report.stages.selected = out.length;
  report.verificationKept = kept;
  report.perTask = Object.fromEntries(taskIds.map((t) => [t, out.filter((a) => a.tasks.includes(t)).length]));
  report.coverage = Object.fromEntries(OSES.map((os) => [os, out.filter((a) => a.platforms[os]).length]));
  report.coverageBySource = Object.fromEntries(OSES.map((os) => [os, count(out.map((a) => a.platforms[os]?.source).filter(Boolean))]));
  report.missingRecipes = Object.fromEntries(OSES.map((os) => [os, count(chosen.map((c) => c.app).filter((a) => !a.platforms[os]).map((a) => (a.misses[os] || 'no source').replace(/^(scoop|homebrew) [^:]+: /, '$1: ').replace(/^\S+ (has no sha256)/, 'asset $1')))]));
  report.missingZh = out.filter((a) => !a.summary_zh).map((a) => a.id);
  report.agent = { apps: out.filter((a) => a.agent).map((a) => a.id), unused: Object.keys(verbs.apps).filter((id) => !out.some((a) => a.id === id)) };
  if (report.agent.unused.length) log(`agent verbs for apps not in the catalog: ${report.agent.unused.join(', ')}`);
  report.github = { repos: sigs.size, restCallsMade: report.apiCalls.rest || 0, rate: gh.rate };
  report.requests = f.counts;
  fs.mkdirSync(path.join(o.cache, 'report'), { recursive: true });
  fs.writeFileSync(path.join(o.cache, 'report', 'build-report.json'), JSON.stringify(report, null, 2));
  return { report, catalog };

  function entry(a, listed) {
    const fh = a.g.flathub;
    const summaryZh = fh?.summary_zh || zh.summaries?.[a.id] || null;
    const e = {
      id: a.id,
      name: a.name,
      name_zh: ov.name_zh?.[a.id] || zh.names?.[a.id] || fh?.name_zh || a.name,
      summary: a.summary,
      summary_zh: summaryZh,
      summary_zh_source: fh?.summary_zh ? 'flathub' : summaryZh ? 'draft' : null,
      tasks: listed,
      kind: a.kind,
      ...(a.card ? { card: a.card } : {}),
      icon: a.icon,
      screenshots: a.screenshots,
      homepage: a.homepage,
      github: a.github,
      license: a.license,
      usage: usageTier(a.signals),
      signals: a.signals,
      score: a.score,
      scoreParts: a.scoreParts,
      platforms: Object.fromEntries(OSES.filter((os) => a.platforms[os]).map((os) => [os, a.platforms[os]])),
      refs: a.refs,
      scan: null,
      ...(verbs.apps[a.id] ? { agent: verbs.apps[a.id] } : {}),
    };
    return e;
  }
}

// Top 3 of each task get an editor-style note (drafts live in data/zh.json).
function addNotes(out, taskIds, zh, log) {
  const missing = [];
  for (const t of taskIds) {
    for (const a of out.filter((x) => x.tasks.includes(t)).slice(0, 3)) {
      const n = zh.notes?.[a.id];
      if (!n) { missing.push(a.id); continue; }
      Object.assign(a, { note_zh: n.zh, note_en: n.en, note_source: n.source || 'draft' });
    }
  }
  // keep the contract's key order: notes sit after summary_zh_source
  for (let i = 0; i < out.length; i++) {
    const a = out[i];
    if (!a.note_zh) continue;
    const { note_zh, note_en, note_source, ...rest } = a;
    const keys = Object.keys(rest);
    const at = keys.indexOf('summary_zh_source') + 1;
    out[i] = Object.fromEntries([...keys.slice(0, at).map((k) => [k, rest[k]]), ['note_zh', note_zh], ['note_en', note_en], ['note_source', note_source], ...keys.slice(at).map((k) => [k, rest[k]])]);
  }
  if (missing.length) log(`notes missing for ${[...new Set(missing)].length} top apps: ${[...new Set(missing)].join(', ')}`);
}

// catalog/agent-verbs.json (reviewed by a person): every section must pass the
// engine's validateAgent, or the build stops.
export function loadVerbs(file) {
  const v = readJson(file);
  if (v.schema !== 1 || !v.apps || typeof v.apps !== 'object') throw new Error(`${file}: expected { schema: 1, apps: { id: agent } }`);
  const errors = Object.entries(v.apps).flatMap(([id, agent]) => validateAgent(agent).map((e) => `${id}: ${e}`));
  if (errors.length) throw new Error(`${file}: invalid agent sections:\n  ${errors.join('\n  ')}`);
  return v;
}

function count(list) {
  const m = {};
  for (const x of list) m[x] = (m[x] || 0) + 1;
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
}

// The engine's GitHub client, with its API calls counted (and none at all in cache-only mode).
// Without revalidation a conditional request (one the engine makes for an answer it already
// has) is refused, and the engine then serves its cached copy.
function countingFetch(report, cacheOnly, revalidate = true) {
  return async (url, init) => {
    if (cacheOnly) throw new Error('cache-only');
    if (!revalidate && init?.headers?.['If-None-Match']) throw new Error('no-revalidate');
    if (String(url).startsWith('https://api.github.com/')) report.apiCalls.rest = (report.apiCalls.rest || 0) + 1;
    return fetch(url, init);
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { values: v } = parseArgs({
    options: {
      'cache-only': { type: 'boolean' }, 'no-revalidate': { type: 'boolean' }, flathub: { type: 'string' }, 'max-apps': { type: 'string' }, 'per-task': { type: 'string' },
      'min-per-task': { type: 'string' }, 'probe-cap': { type: 'string' }, 'repology-cap': { type: 'string' }, out: { type: 'string' },
      'no-sign': { type: 'boolean' }, dry: { type: 'boolean' },
    },
  });
  const num = (x, d) => (x == null ? d : Number(x));
  const t0 = Date.now();
  const { report } = await build({
    cacheOnly: Boolean(v['cache-only']), revalidate: !v['no-revalidate'], flathub: num(v.flathub, 500), maxApps: num(v['max-apps'], 200), perTask: num(v['per-task'], 12),
    minPerTask: num(v['min-per-task'], 3), probeCap: num(v['probe-cap'], 320), repologyCap: num(v['repology-cap'], 450),
    ...(v.out ? { out: path.resolve(v.out) } : {}), sign: !v['no-sign'], dry: Boolean(v.dry),
  });
  log(JSON.stringify({ stages: report.stages, gates: report.gates, perTask: report.perTask, coverage: report.coverage, apiCalls: report.apiCalls }, null, 1));
  log(`done in ${Math.round((Date.now() - t0) / 1000)} s`);
}
