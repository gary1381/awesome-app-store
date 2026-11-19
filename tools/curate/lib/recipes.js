// Pinned recipes per OS. Each builder returns { ok: true, platform } or
// { ok: false, reason }, so the docs can say why an OS has no recipe.
//
// platform = { source, arch, recipe, verified: null }
// recipe   = the shape validateRecipe(r, { pinned: true }) accepts.
import { planCandidates } from '../../../src/engine/strategies.js';
import { pickAsset, assetFormat } from '../../../src/engine/platform.js';
import { windowsPortable } from './github.js';

const no = (reason) => ({ ok: false, reason });
const HEX64 = /^[0-9a-f]{64}$/;

export const PLATFORMS = {
  linux: { os: 'linux', arch: 'x64', libc: 'gnu' },
  windows: { os: 'windows', arch: 'x64', libc: null },
  mac: { os: 'mac', arch: 'arm64', libc: null },
};

function recipe(id, strategy, version, steps, kind) {
  return { schema: 1, repo: id, strategy, version: String(version || ''), steps, launch: { kind } };
}

// Last path segment that looks like a file ("…/x.zip/download" on SourceForge).
export function fileFromUrl(url) {
  let segs;
  try { segs = new URL(url).pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s)); } catch { return null; }
  const f = [...segs].reverse().find((s) => /\.[a-z0-9]{2,8}$/i.test(s));
  return f && !/[\\/]/.test(f) ? f : null;
}

const posix = (...parts) => parts.filter(Boolean).join('/').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '');

// --- Scoop (Windows) --------------------------------------------------------------

// post_install lines that change what was unpacked (beyond writing config files)
const RISKY_POST = /\b(Move-Item|Rename-Item|Expand-\w+|Invoke-\w+|Start-Process|reg\s+import|Start-BitsTransfer)\b/i;

// A pre_install that only writes settings files (portable markers, ini) and
// moves nothing. Still refused; counted so the report can say what allowing it would add.
export function configOnly(script) {
  const t = [].concat(script).join('\n');
  return /\b(New-Item|Set-Content|Add-Content)\b/.test(t) && !/(Copy-Item|Move-Item|Rename-Item|Remove-Item|Expand-|Invoke-|movedir|Start-Process|reg\s|Get-ChildItem|ForEach|\$env:)/i.test(t);
}

export function scoopRecipe(rec, id) {
  const m = rec.manifest || {};
  const a = m.architecture?.['64bit'] || {};
  const get = (k) => a[k] ?? m[k];
  if (get('installer')) return no('runs an installer');
  if (get('pre_install')) return no(configOnly(get('pre_install')) ? 'has a pre_install script (config files only)' : 'has a pre_install script');
  if (m.innosetup || a.innosetup) return no('Inno Setup installer');
  if (m.depends) return no(`depends on ${[].concat(m.depends).join(', ')}`);
  if (get('extract_to') || m.psmodule) return no('unusual layout (extract_to / psmodule)');
  const post = [].concat(get('post_install') || []).join('\n');
  if (RISKY_POST.test(post)) return no('post_install moves, unpacks or runs files');
  const urls = [].concat(get('url') ?? []);
  const hashes = [].concat(get('hash') ?? []);
  if (urls.length !== 1) return no(urls.length ? 'several downloads' : 'no download');
  let url = urls[0];
  let file = null;
  const frag = url.indexOf('#/');
  if (frag >= 0) {
    file = url.slice(frag + 2);
    url = url.slice(0, frag);
    if (!/^[\w .()+-]+\.exe$/i.test(file)) return no(`renamed download (#/${file})`);
  }
  if (!/^https:\/\//i.test(url)) return no('download is not https');
  file ||= fileFromUrl(url);
  if (!file) return no('download has no file name');
  const fmt = /\.zip$/i.test(file) ? 'zip' : /\.exe$/i.test(file) ? 'exe' : null;
  if (!fmt) return no(`not a portable zip or exe (${file.split('.').pop()})`);
  const hash = String(hashes[0] || '').toLowerCase().replace(/^sha256:/, '');
  if (!HEX64.test(hash)) return no('no sha256 in the manifest');

  const shortcuts = get('shortcuts') || [];
  const bins = [].concat(get('bin') || []).map((b) => (Array.isArray(b) ? b[0] : b)).filter((b) => typeof b === 'string');
  const target = shortcuts[0]?.[0] || bins.find((b) => /\.exe$/i.test(b));
  if (!target || !/\.exe$/i.test(target)) return no('names no program (.exe)');
  const kind = shortcuts.length ? 'gui' : 'cli';
  const dl = { type: 'download', url, file, sha256: hash };
  let steps;
  if (fmt === 'zip') {
    const entry = posix(get('extract_dir'), target);
    if (entry.split('/').includes('..') || /^[a-z]:|^\//i.test(entry)) return no('program path leaves the folder');
    steps = [dl, { type: 'extract', file }, { type: 'find-entry', entry, kind }];
  } else {
    if (/[\\/]/.test(target)) return no('program is not the downloaded exe');
    const name = target;
    steps = [dl, { type: 'place-binary', file, name }, { type: 'find-entry', entry: name, kind }];
  }
  return { ok: true, kind, platform: { source: 'scoop', arch: 'x64', recipe: recipe(id, 'pinned-scoop', m.version, steps, kind), verified: null } };
}

// --- Homebrew (Mac) ---------------------------------------------------------------

const BAD_ARTIFACTS = ['pkg', 'installer', 'preflight', 'postflight', 'stage_only'];

export function caskRecipe(rec, id) {
  const c = rec.cask || {};
  if (c.deprecated || c.disabled) return no('cask is deprecated or disabled');
  if (!c.sha256 || c.sha256 === 'no_check' || !HEX64.test(c.sha256)) return no('cask has no sha256 (no_check)');
  const kinds = new Set((c.artifacts || []).flatMap((x) => Object.keys(x)));
  const bad = BAD_ARTIFACTS.find((k) => kinds.has(k));
  if (bad) return no(`cask uses ${bad}`);
  if (c.container?.nested || c.rename?.length) return no('nested or renamed download');
  const app = (c.artifacts || []).find((x) => x.app)?.app?.find((x) => typeof x === 'string');
  if (!app || !/\.app$/i.test(app)) return no('cask has no .app');
  if (!/^https:\/\//i.test(c.url || '')) return no('download is not https');
  const file = fileFromUrl(c.url);
  const fmt = file && /\.dmg$/i.test(file) ? 'dmg' : file && /\.zip$/i.test(file) ? 'zip' : null;
  if (!fmt) return no(`not a dmg or zip (${file || 'no file name'})`);
  if (fmt === 'dmg' && app.includes('/')) return no('the .app sits in a folder inside the dmg');
  const dl = { type: 'download', url: c.url, file, sha256: c.sha256 };
  const steps = fmt === 'dmg'
    ? [dl, { type: 'dmg-copy', file }, { type: 'find-entry', entry: app, kind: 'gui' }]
    : [dl, { type: 'extract', file }, { type: 'find-entry', entry: app, kind: 'gui' }];
  // The API's top-level URL is the Apple Silicon one; macOS-named variations hold the Intel one.
  const intel = Object.entries(c.variations || {}).find(([k, v]) => !/^arm64_|_linux$/.test(k) && v.url && v.url !== c.url);
  const version = String(c.version || '').split(',')[0];
  return { ok: true, kind: 'gui', platform: { source: 'homebrew', arch: intel ? 'arm64' : 'universal', recipe: recipe(id, 'pinned-homebrew', version, steps, 'gui'), verified: null } };
}

// --- GitHub releases (all three OSes) -------------------------------------------------

const sha = (a) => (a?.digest || '').replace(/^sha256:/, '').toLowerCase();

// Linux through the store's own strategy ladder; Windows and Mac by picking an
// asset the same way the store does. Every download must carry GitHub's sha256.
export async function githubRecipes(facts, id, { gh, tools, kind = 'gui' }) {
  const out = { linux: no('no Linux build in recent releases'), windows: no('no portable Windows build'), mac: no('no Mac build') };

  const cands = await planCandidates(facts, { gh, tools, platform: PLATFORMS.linux }).catch((e) => [{ error: e.message }]);
  const c = cands.find((x) => x.strategy === 'release-binary' || x.strategy === 'release-web');
  if (c) {
    const dls = c.recipe.steps.filter((s) => s.type === 'download');
    const fmt = assetFormat(dls[0]?.file || '');
    const fmtOk = ['appimage', 'tar', 'zip'].includes(fmt) || (kind === 'cli' && fmt === 'raw');
    if (!dls.every((s) => HEX64.test(s.sha256 || ''))) out.linux = no(`${dls[0]?.file} has no sha256 on GitHub`);
    else if (!fmtOk) out.linux = no(`${dls[0]?.file} is not an AppImage, tarball or zip`);
    else {
      const steps = c.recipe.steps.map((s) => {
        const t = { ...s };
        if (t.type === 'find-entry') t.kind = c.strategy === 'release-web' ? undefined : kind;
        if (t.size == null) delete t.size;
        if (t.kind === undefined) delete t.kind;
        return t;
      });
      const k = c.strategy === 'release-web' ? 'static' : kind;
      out.linux = { ok: true, platform: { source: 'github-release', arch: 'x64', recipe: recipe(id, 'pinned-github', c.recipe.version, steps, k), verified: null } };
      // a web app (HTML/JS bundle) is the same files on every OS
      if (k === 'static') {
        for (const os of ['windows', 'mac']) out[os] = { ok: true, platform: { ...structuredClone(out.linux.platform), arch: 'any' } };
        out.linux.platform.arch = 'any';
        return out;
      }
    }
  }

  // newest stable release with an asset in one of the wanted formats (in order of preference)
  const pick = (plat, formats, test = () => true) => {
    for (const r of facts.releases.filter((x) => !x.prerelease)) {
      const ranked = pickAsset(r.assets, plat, facts.repo).filter(test);
      for (const f of formats) {
        const a = ranked.find((x) => x.format === f);
        if (a) return { a, r };
      }
    }
    return null;
  };

  // a command-line tool ships as one exe (yt-dlp.exe); an app as a portable zip
  const w = kind === 'cli'
    ? pick(PLATFORMS.windows, ['exe', 'zip'], (a) => !/(^|[-_. ])(setup|install|installer)([-_. ]|$)/i.test(a.name))
    : pickPortable(facts);
  if (w && !HEX64.test(sha(w.a))) out.windows = no(`${w.a.name} has no sha256 on GitHub`);
  else if (w) {
    const dl = { type: 'download', url: w.a.url, file: w.a.name, sha256: sha(w.a), size: w.a.size };
    const steps = w.a.format === 'zip'
      ? [dl, { type: 'extract', file: w.a.name }, { type: 'find-entry', hint: facts.repo, kind }]
      : [dl, { type: 'place-binary', file: w.a.name, name: w.a.name }, { type: 'find-entry', entry: w.a.name, kind }];
    out.windows = { ok: true, platform: { source: 'github-release', arch: w.a.arch || 'x64', recipe: recipe(id, 'pinned-github', w.r.tag, steps, kind), verified: null } };
  }

  const m = pick(PLATFORMS.mac, kind === 'cli' ? ['raw', 'zip'] : ['dmg', 'zip']);
  if (m && !HEX64.test(sha(m.a))) out.mac = no(`${m.a.name} has no sha256 on GitHub`);
  else if (m) {
    const dl = { type: 'download', url: m.a.url, file: m.a.name, sha256: sha(m.a), size: m.a.size };
    const steps = m.a.format === 'dmg' ? [dl, { type: 'dmg-copy', file: m.a.name }, { type: 'find-entry', hint: facts.repo, kind: 'gui' }]
      : m.a.format === 'zip' ? [dl, { type: 'extract', file: m.a.name }, { type: 'find-entry', hint: facts.repo, kind }]
        : [dl, { type: 'place-binary', file: m.a.name, name: facts.repo.toLowerCase() }, { type: 'find-entry', entry: facts.repo.toLowerCase(), kind }];
    out.mac = { ok: true, platform: { source: 'github-release', arch: m.a.arch || 'universal', recipe: recipe(id, 'pinned-github', m.r.tag, steps, m.a.format === 'dmg' ? 'gui' : kind), verified: null } };
  }
  return out;
}

// Newest stable release with a portable Windows build. "ShareX-1.0-portable-x64.zip"
// names no OS, but a portable zip is a Windows build.
function pickPortable(facts) {
  for (const r of facts.releases.filter((x) => !x.prerelease)) {
    const named = r.assets.map((a) => ({ ...a, real: a.name, name: /portable/i.test(a.name) && !/(linux|mac|darwin|osx)/i.test(a.name) ? a.name.replace(/portable/i, 'portable-windows') : a.name }));
    const ranked = pickAsset(named, PLATFORMS.windows, facts.repo).filter(windowsPortable);
    const a = ranked.find((x) => x.format === 'zip') || ranked.find((x) => x.format === 'exe');
    if (a) return { a: { ...a, name: a.real }, r };
  }
  return null;
}

// The sha256 list that identifies a recipe; verification carries over while it is unchanged.
export function recipeFingerprint(r) {
  return (r?.steps || []).map((s) => (s.type === 'download' ? s.sha256
    : s.type === 'find-system' ? `system:${s.names.join('+')}${s.paths ? `@${s.paths.join('+')}` : ''}` : null))
    .filter(Boolean).join(',');
}

// An app the computer may already have (LibreOffice): link it instead of
// downloading it. spec = { names, label, kind, paths? } (data/overrides.json "system").
export function systemPlatform(id, spec) {
  const step = { type: 'find-system', names: spec.names, label: spec.label, kind: spec.kind || 'gui', ...(spec.paths?.length ? { paths: spec.paths } : {}) };
  return { source: 'system', recipe: recipe(id, 'pinned-system', 'system', [step], spec.kind || 'gui'), verified: null };
}

// Linux recipes from the releases after the newest one, newest first: what a
// computer whose glibc is too old for the newest build can use instead.
export async function olderLinuxRecipes(facts, id, { gh, tools = {}, kind = 'gui', max = 3 } = {}) {
  const out = [], seen = new Set();
  const newest = (await githubRecipes(facts, id, { gh, tools, kind })).linux;
  if (newest.ok) seen.add(recipeFingerprint(newest.platform.recipe));
  const stable = facts.releases.filter((r) => !r.prerelease);
  for (let i = 1; i < stable.length && out.length < max; i++) {
    const r = await githubRecipes({ ...facts, releases: stable.slice(i) }, id, { gh, tools, kind });
    if (!r.linux.ok) continue;
    const fp = recipeFingerprint(r.linux.platform.recipe);
    if (seen.has(fp)) continue;
    seen.add(fp);
    out.push(r.linux.platform);
  }
  return out;
}
