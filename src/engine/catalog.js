// Shelves: the bundled catalog, plus any awesome-* list turned into a shelf.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function loadCatalog() {
  const candidates = [
    path.join(HERE, '..', '..', 'catalog', 'catalog.json'),
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'catalog', 'catalog.json'),
  ];
  for (const f of candidates) {
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* next */ }
  }
  return { shelves: [] };
}

const NOT_REPO = new Set(['sponsors', 'topics', 'features', 'about', 'marketplace', 'orgs', 'apps', 'site', 'collections', 'trending', 'login', 'settings']);

// Link text may hold one level of brackets: [![Open-Source Software][oss icon]](https://github.com/o/r)
const GH_LINK = /\[((?:[^[\]]|\[[^\]]*\])*)\]\((https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?))(?:\.git)?\/?(?:[#?][^)]*)?\)/g;
// Badges and icons: [![alt][ref]](url), [![alt](img)](url), ![alt](img), ![alt][ref]
const BADGE = /\[!\[[^\]]*\](?:\[[^\]]*\]|\([^)]*\))\]\([^)]*\)|!\[[^\]]*\](?:\[[^\]]*\]|\([^)]*\))/g;
const LIST_TOPICS = new Set(['awesome-list', 'awesome-lists', 'curated-list', 'lists']);

// "awesome-python", "Awesome-Linux-Software-zh_CN", "rust-awesome": lists of
// projects, not apps. A bare "awesome" (the window manager) is not.
export function looksLikeList(repo, topics = []) {
  return /^awesome[-_.]|[-_.]awesome([-_.]|$)/i.test(repo) || topics.some((t) => LIST_TOPICS.has(t));
}

// Markdown of an awesome list → sections of GitHub repos.
export function parseAwesomeList(markdown, { self = '' } = {}) {
  const sections = [];
  let section = { title: 'Top', items: [] };
  const seen = new Set();
  for (const line of String(markdown).split(/\r?\n/)) {
    const h = line.match(/^(#{2,5})\s+(.+?)\s*#*$/);
    if (h) {
      if (section.items.length) sections.push(section);
      section = { title: stripMd(h[2]), items: [] };
      continue;
    }
    const item = line.match(/^\s*[-*+]\s+(.*)$/);
    if (!item) continue;
    const body = item[1];
    const links = [...body.matchAll(GH_LINK)];
    if (!links.length) continue;
    const source = links.find((l) => /source|code|github/i.test(l[1])) || links[0];
    const owner = source[3], repo = source[4];
    if (NOT_REPO.has(owner.toLowerCase())) continue;
    const id = `${owner}/${repo}`.toLowerCase();
    if (id === self.toLowerCase() || seen.has(id)) continue;
    seen.add(id);
    const clean = body.replace(BADGE, '').trim();
    const name = stripMd(clean.match(/^\*{0,2}\[((?:[^[\]]|\[[^\]]*\])+)\]/)?.[1] || clean.match(/^\*\*([^*]+)\*\*/)?.[1] || repo) || repo;
    // drop "([Demo](…), [Source Code](…))" groups and `License` tags; keep the sentence
    const rest = clean.replace(/^\*{0,2}\[(?:[^[\]]|\[[^\]]*\])+\](?:\([^)]+\))?\*{0,2}\s*[-–—:]*\s*/, '').replace(/^\*\*[^*]+\*\*\s*[-–—:]*\s*/, '')
      .replace(/\((?:[^()]|\([^()]*\))*\)/g, (g) => (g.includes('](') ? '' : g))
      .replace(/`[^`]+`/g, '');
    const description = stripMd(rest).replace(/\s+/g, ' ').trim().slice(0, 200);
    const tags = [...body.matchAll(/`([^`]+)`/g)].map((m) => m[1]).slice(0, 3);
    section.items.push({ owner, repo, name, description, tags, ...(looksLikeList(repo) ? { list: true } : {}) });
  }
  if (section.items.length) sections.push(section);
  // a list of lists (sindresorhus/awesome): every entry opens as a list
  const all = sections.flatMap((s) => s.items);
  if (all.filter((i) => i.list).length > all.length / 2) for (const i of all) i.list = true;
  return sections;
}

function stripMd(s) {
  return String(s).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/<[^>]+>/g, '').trim();
}
