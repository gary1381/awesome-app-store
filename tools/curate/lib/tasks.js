// Map an app to 1–3 "I want to…" tasks: Flathub (FreeDesktop) categories first,
// then keywords in the name, summaries and awesome-list section.
//
// catalog/tasks.json gives each task its Flathub categories and keywords.
// data/overrides.json "taskRules" adds, per task, extra keywords and a
// `require` pattern the app's own words must match (so a "YouTube Music"
// player is not filed under "Download videos", nor a "programming language"
// under "Learn"). With `categoryOk`, a matching specific category is enough.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// FreeDesktop main categories say little on their own ("Utility", "Office").
const MAIN = new Set(['AudioVideo', 'Audio', 'Video', 'Development', 'Education', 'Graphics', 'Network', 'Office', 'Science', 'Settings', 'System', 'Utility']);

export function loadTasks(file = path.join(ROOT, 'catalog', 'tasks.json')) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).tasks;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// "re:…" keywords (from taskRules) are patterns; others match as whole words
function kwRegex(k) {
  if (k.startsWith('re:')) return new RegExp(k.slice(3), 'i');
  if (/[㐀-鿿]/.test(k)) return new RegExp(esc(k));
  return new RegExp(`(^|[^a-z0-9])${esc(k.toLowerCase())}($|[^a-z0-9])`, 'i');
}

export function makeMapper(tasks, rules = {}) {
  const compiled = tasks.map((t) => ({
    id: t.id,
    cats: new Set(t.flathub),
    kws: [...new Set([...t.keywords, ...(rules[t.id]?.extra || [])])].map(kwRegex),
    require: rules[t.id]?.require ? new RegExp(rules[t.id].require, 'i') : null,
    categoryOk: Boolean(rules[t.id]?.categoryOk),
  }));
  // { name, summary, categories, sections } → ['photo', 'draw']
  return function mapTasks({ name = '', summary = '', categories = [], sections = [] }) {
    const score = new Map();
    const add = (id, n) => score.set(id, (score.get(id) || 0) + n);
    const cats = new Set(categories);
    const own = `${name} ${summary}`;
    for (const t of compiled) {
      let catPts = 0;
      for (const c of cats) if (t.cats.has(c)) catPts = Math.max(catPts, MAIN.has(c) ? 1 : 3);
      const kwIn = (text) => t.kws.some((re) => re.test(text));
      let pts = catPts;
      if (kwIn(name)) pts += 3;
      else if (kwIn(summary)) pts += 2;
      if (sections.some((s) => kwIn(s))) pts += 1;
      if (!pts) continue;
      if (t.require && !t.require.test(own) && !(t.categoryOk && catPts === 3)) continue;
      add(t.id, pts);
    }
    const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
    // the best task always; others only with real evidence (a specific category or a keyword)
    return ranked.filter(([, s], i) => i === 0 || s >= 3).slice(0, 3).map(([id]) => id);
  };
}
