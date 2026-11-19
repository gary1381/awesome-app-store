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
    const links = [...body.matchAll(/\[([^\]]+)\]\((https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?))(?:\.git)?\/?(?:[#?][^)]*)?\)/g)];
    if (!links.length) continue;
    const source = links.find((l) => /source|code|github/i.test(l[1])) || links[0];
    const owner = source[3], repo = source[4];
    if (NOT_REPO.has(owner.toLowerCase())) continue;
    const id = `${owner}/${repo}`.toLowerCase();
    if (id === self.toLowerCase() || seen.has(id)) continue;
    seen.add(id);
    const name = stripMd(body.match(/^\[([^\]]+)\]/)?.[1] || repo);
    // drop "([Demo](…), [Source Code](…))" groups and `License` tags; keep the sentence
    const rest = body.replace(/^\[[^\]]+\]\([^)]+\)\s*[-–—:]*\s*/, '')
      .replace(/\((?:[^()]|\([^()]*\))*\)/g, (g) => (g.includes('](') ? '' : g))
      .replace(/`[^`]+`/g, '');
    const description = stripMd(rest).replace(/\s+/g, ' ').trim().slice(0, 200);
    const tags = [...body.matchAll(/`([^`]+)`/g)].map((m) => m[1]).slice(0, 3);
    section.items.push({ owner, repo, name, description, tags });
  }
  if (section.items.length) sections.push(section);
  return sections;
}

function stripMd(s) {
  return String(s).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/<[^>]+>/g, '').trim();
}
