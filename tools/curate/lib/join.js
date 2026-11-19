// Join records from every source into apps: by GitHub repo, else by homepage,
// else by name. A join that would put two Flathub apps or two different GitHub
// repos into one app is refused, and the looser joins (a bare domain, a name)
// also need the two sides to share a name word, so "Notes" from one source
// never swallows another source's "Notes".
import { homepageKey, nameKey } from './text.js';

const STOP = new Set(['org', 'com', 'net', 'io', 'www', 'app', 'apps', 'the', 'and', 'for', 'desktop', 'github', 'gitlab', 'client', 'free', 'open', 'source', 'linux', 'windows', 'mac', 'macos']);
const domainOf = (hp) => (hp ? hp.split('/')[0].split('.').slice(-2).join('.') : null);

function words(r) {
  const parts = [r.name, r.token, r.appId, r.github, homepageKey(r.homepage)?.split('/')[0]];
  const w = new Set();
  for (const p of parts) for (const t of String(p || '').toLowerCase().split(/[^a-z0-9]+/)) if (t.length >= 3 && !STOP.has(t)) w.add(t);
  return w;
}

export function joinRecords(records) {
  const parent = records.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const info = records.map((r) => ({
    flathub: new Set(r.source === 'flathub' ? [r.appId] : []),
    github: new Set(r.github ? [r.github] : []),
    domains: new Set([domainOf(homepageKey(r.homepage))].filter(Boolean)),
    words: words(r),
  }));
  const size = (x, y) => new Set([...x, ...y]).size;
  const shares = (x, y) => [...x].some((v) => y.has(v));

  // loose: also needs a shared name word (and, for names, the same domain)
  const merge = (a, b, loose = null) => {
    a = find(a); b = find(b);
    if (a === b) return;
    const A = info[a], B = info[b];
    if (size(A.flathub, B.flathub) > 1 || size(A.github, B.github) > 1) return;
    if (loose && !shares(A.words, B.words)) return;
    if (loose === 'name' && !shares(A.domains, B.domains)) return;
    parent[b] = a;
    for (const k of Object.keys(A)) for (const v of B[k]) A[k].add(v);
  };

  const pass = (keyOf, loose) => {
    const first = new Map();
    records.forEach((r, i) => {
      const k = keyOf(r);
      if (!k) return;
      if (first.has(k)) merge(first.get(k), i, typeof loose === 'function' ? loose(k) : loose);
      else first.set(k, i);
    });
  };
  pass((r) => r.github, null);
  // a homepage with a path names one app; a bare domain may host several
  pass((r) => homepageKey(r.homepage), (k) => (k.includes('/') ? null : 'domain'));
  pass((r) => nameKey(r.name), 'name');

  const groups = new Map();
  records.forEach((r, i) => {
    const g = find(i);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  });
  return [...groups.values()].map(toGroup);
}

function toGroup(recs) {
  const by = (s) => recs.filter((r) => r.source === s);
  const casks = by('homebrew').sort((a, b) => (b.installs - a.installs) || (a.token.includes('@') - b.token.includes('@')));
  // Extras holds the GUI apps, Main the command-line tools
  const scoop = by('scoop').sort((a, b) => (b.gui - a.gui) || (a.bucket === 'extras' ? -1 : 1));
  return {
    github: recs.find((r) => r.github)?.github || null,
    flathub: by('flathub')[0] || null,
    casks,
    scoop,
    awesome: by('awesome'),
    records: recs,
  };
}
