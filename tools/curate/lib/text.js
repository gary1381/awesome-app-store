// Small text helpers: join keys, slugs, Chinese detection.

// Owners whose repos package someone else's app (Flathub manifests, Scoop
// buckets, Homebrew taps), and GitHub paths that are not repos.
const NOT_APP_OWNERS = new Set(['flathub', 'scoopinstaller', 'homebrew', 'sponsors', 'orgs', 'topics', 'apps', 'features', 'marketplace', 'collections', 'settings', 'login', 'about', 'site', 'trending']);

// "https://github.com/KDE/krita/releases/download/…" → "kde/krita"
export function githubOf(url) {
  const m = String(url || '').match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i);
  if (!m) return null;
  const owner = m[1].toLowerCase();
  const repo = m[2].replace(/\.git$/i, '').toLowerCase();
  if (NOT_APP_OWNERS.has(owner) || !repo || repo === 'releases' || /^homebrew-/.test(repo)) return null;
  return `${owner}/${repo}`;
}

// Homepage join key: host + path, no scheme, www., index page or trailing slash.
// Bare GitHub/GitLab/SourceForge hosts say nothing about which app it is.
const GENERIC_HOSTS = /^(github\.com|gitlab\.com|sourceforge\.net|codeberg\.org|apps\.apple\.com|play\.google\.com|flathub\.org)$/;
export function homepageKey(url) {
  if (!url) return null;
  let u;
  try { u = new URL(String(url).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const p = decodeURIComponent(u.pathname).toLowerCase().replace(/\/(index\.html?|en|en-us|home)?\/?$/, '').replace(/\/+$/, '');
  if (!p && GENERIC_HOSTS.test(host)) return null;
  if (host === 'github.com') return null;          // joined by repo instead
  return host + p;
}

export function nameKey(name) {
  const k = String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9一-鿿]+/g, '');
  return k.length >= 3 ? k : null;
}

export function slug(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'app';
}

const CJK = /[㐀-鿿]/g;
// "Really Chinese": mostly CJK letters, not the English text sent back again.
export function isChinese(s, english = '') {
  if (!s || s === english) return false;
  const letters = String(s).replace(/[\s\d\p{P}\p{S}]/gu, '');
  const cjk = (String(s).match(CJK) || []).length;
  return cjk >= 2 && cjk / Math.max(1, letters.length) >= 0.3;
}

export function firstSentence(s, max = 160) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  const cut = t.match(/^(.{20,}?[.!?。！？])(\s|$)/)?.[1] || t;
  return cut.length > max ? cut.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : cut;
}

export const DAY = 86_400_000;
export function daysSince(iso, now = Date.now()) {
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  return Number.isFinite(t) ? (now - t) / DAY : Infinity;
}
