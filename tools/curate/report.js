#!/usr/bin/env node
// Results tables for docs/CURATION.md, from the last build report, the
// catalog and the last verify run.
//
//   node tools/curate/report.js            print the tables
//   node tools/curate/report.js --write    replace the results section of docs/CURATION.md
//   node tools/curate/report.js --chart    also draw docs/curation/apps-per-task.png (python3 + matplotlib)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { DEFAULT_CACHE } from './lib/fetch.js';
import { loadTasks } from './lib/tasks.js';
import { readCatalog } from './lib/catalog.js';
import { ROOT, CATALOG } from './sign.js';

const DOC = path.join(ROOT, 'docs', 'CURATION.md');
const START = '<!-- results:start -->', END = '<!-- results:end -->';
const fmt = (n) => (n == null ? '–' : Number(n).toLocaleString('en-US'));
const row = (cells) => `| ${cells.join(' | ')} |`;
const table = (head, rows) => [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n');
const OS_LABEL = { linux: 'Linux', windows: 'Windows', mac: 'Mac' };

export function renderResults({ report, cat, verify, tasks }) {
  const out = [];
  const st = report.stages;
  out.push(`Built ${cat.generatedAt}; Linux verification ${cat.verification?.linux || 'not run'}.`, '');

  out.push('### Counts at each stage', '');
  const g = report.gates;
  out.push(table(['Stage', 'Count', 'Notes'], [
    ['Flathub apps read (top by installs last month)', fmt(st.sources.flathub), 'desktop apps only'],
    ['Homebrew casks', fmt(st.sources.homebrew), `${fmt(st.sources.homebrewWithApp)} install a .app`],
    ['Scoop manifests (Extras + Main)', fmt(st.sources.scoop), `${fmt(st.sources.scoopGui)} have a Start-menu shortcut`],
    ['Awesome-list entries', fmt(st.sources.awesomeItems), `${st.sources.awesomeLists} lists`],
    ['Records after the join → apps', fmt(st.join.groups), `from ${fmt(st.join.records)} records`],
    ['Candidates (desktop evidence or on an awesome list)', fmt(st.join.candidates), Object.entries(st.join.candidatesBySource).map(([k, v]) => `${k} ${fmt(v)}`).join(', ')],
    ['Desktop GUI apps', fmt(st.gui), 'Flathub, a cask .app, a Scoop shortcut, or an AppImage/dmg release'],
    ['Passed gate 1: open-source license', fmt(g.license), ''],
    ['Passed gate 2: not archived / end-of-life', fmt(g.archived), ''],
    ['Passed gate 3: a release within 2 years', fmt(g.release), ''],
    ['Passed gate 4: at least one pinned recipe', fmt(g.recipe), 'GitHub-only apps not probed count by their release files'],
    ['Eligible (has a task, not excluded)', fmt(st.eligibleFinal), `${st.excluded.length} excluded, ${fmt(st.young?.length || 0)} repos under a year old, ${fmt(st.noTask)} without a task`],
    ['**Selected**', `**${fmt(cat.apps.length)}**`, ''],
  ]));
  out.push('');
  if (report.gateExamples) {
    out.push('Examples of rejected candidates (first few by score):', '');
    for (const [gate, ex] of Object.entries(report.gateExamples)) if (ex.length) out.push(`* **${gate}** (${fmt(report.gateFailures[gate])}): ${ex.slice(0, 6).map((e) => `\`${e.split(':')[0]}\` (${e.split(': ').slice(1).join(': ')})`).join(', ')}`);
    out.push('');
  }
  if (st.excluded.length) {
    const words = st.excluded.filter((e) => e.includes('(excludeWords)'));
    const editor = st.excluded.filter((e) => !e.includes('(excludeWords)'));
    if (words.length) out.push(`Left out by the VPN/proxy/crypto word filter (${words.length}): ${words.map((e) => `\`${e.split(' ')[0]}\``).join(', ')}.`, '');
    if (editor.length) {
      out.push(`Left out by an editor (\`exclude\` in data/overrides.json, ${editor.length}):`, '');
      for (const e of editor) { const i = e.indexOf(' ('); out.push(`* \`${e.slice(0, i)}\`: ${e.slice(i + 2, -1)}`); }
      out.push('');
    }
  }

  out.push('### Apps per task', '');
  out.push(table(['Task', '中文', 'Apps', 'Linux', 'Windows', 'Mac'], tasks.map((t) => {
    const list = cat.apps.filter((a) => a.tasks.includes(t.id));
    return [`\`${t.id}\` ${t.en}`, t.zh, list.length, ...['linux', 'windows', 'mac'].map((os) => list.filter((a) => a.platforms[os]).length)];
  })));
  out.push('', '![Apps per task](curation/apps-per-task.png)', '');

  out.push('### Top 3 per task', '');
  const plat = (a) => ['linux', 'windows', 'mac'].filter((os) => a.platforms[os]).map((os) => OS_LABEL[os][0] + (a.platforms[os].verified?.ok ? '✓' : a.platforms[os].verified ? '✗' : '')).join(' ');
  out.push(table(['Task', '#', 'App', 'Score', 'Usage', 'OS (✓ verified, ✗ failed)'], tasks.flatMap((t) => cat.apps.filter((a) => a.tasks.includes(t.id)).slice(0, 3)
    .map((a, i) => [i ? '' : `\`${t.id}\``, i + 1, `${a.name} (\`${a.id}\`)`, a.score.toFixed(3), a.usage, plat(a)]))));
  out.push('');

  out.push('### Recipe coverage per OS', '');
  out.push(table(['OS', 'Apps with a pinned recipe', 'By source', 'Most common reasons for no recipe'], ['linux', 'windows', 'mac'].map((os) => [
    OS_LABEL[os], `${report.coverage[os]} of ${cat.apps.length}`,
    Object.entries(report.coverageBySource[os]).map(([k, v]) => `${k} ${v}`).join(', '),
    Object.entries(report.missingRecipes[os] || {}).slice(0, 3).map(([k, v]) => `${k} (${v})`).join('; '),
  ])));
  const three = cat.apps.filter((a) => Object.keys(a.platforms).length === 3).length;
  out.push('', `${three} apps have recipes for all three OSes.`, '');

  out.push('### Linux verification', '');
  if (!verify) out.push('Not run yet.', '');
  else {
    const res = Object.entries(verify.results);
    const failed = res.filter(([, r]) => !r.verified.ok);
    const reasons = {};
    for (const s of verify.skipped) { const k = s.reason.replace(/\d+ MB >/, 'N MB >'); reasons[k] = (reasons[k] || 0) + 1; }
    out.push(table(['Result', 'Apps'], [
      ['ok (installed, program found and executable)', verify.counts.ok],
      ['failed', verify.counts.failed],
      ...Object.entries(reasons).map(([k, v]) => [`skipped: ${k}`, v]),
    ]));
    out.push('', `Run ${verify.at} → ${verify.finishedAt}, ${(verify.downloadedBytes / 1e9).toFixed(2)} GB downloaded, 2 CPU cores.`, '');
    if (failed.length) {
      out.push('Failed installs:', '');
      out.push(table(['App', 'Check', 'Output'], failed.map(([id, r]) => [`\`${id}\``, r.verified.check, String(r.verified.output).replace(/\|/g, '/').slice(0, 120)])));
      out.push('');
    }
  }
  return out.join('\n');
}

function chart(cat, tasks, file) {
  const data = tasks.map((t) => ({ id: t.id, en: t.en, n: cat.apps.filter((a) => a.tasks.includes(t.id)).length, v: cat.apps.filter((a) => a.tasks.includes(t.id) && Object.values(a.platforms).some((p) => p.verified?.ok)).length }));
  const py = `
import json, sys
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
d = json.loads(sys.stdin.read())
rows = sorted(d['rows'], key=lambda r: r['n'])
fig, ax = plt.subplots(figsize=(8, 6.4), dpi=110)
y = range(len(rows))
ax.barh(y, [r['n'] for r in rows], color='#9db4d6', label='listed')
ax.barh(y, [r['v'] for r in rows], color='#2f5d9a', label='verified on Linux')
ax.set_yticks(list(y)); ax.set_yticklabels([r['en'] + '  (' + r['id'] + ')' for r in rows], fontsize=8.5)
for i, r in enumerate(rows): ax.text(r['n'] + 0.2, i, str(r['n']), va='center', fontsize=8)
ax.set_xlabel('apps listed under the task (an app can be under up to 3)')
ax.set_title('Curated catalog: apps per task', fontsize=11)
ax.spines[['top', 'right']].set_visible(False)
ax.legend(loc='lower right', frameon=False, fontsize=8)
fig.tight_layout(); fig.savefig(d['out'])
`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const r = spawnSync('python3', ['-I', '-c', py], { input: JSON.stringify({ rows: data, out: file }), encoding: 'utf8' });
  if (r.status !== 0) throw new Error('chart failed: ' + (r.stderr || r.error?.message));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const { values: v } = parseArgs({ options: { write: { type: 'boolean' }, chart: { type: 'boolean' }, report: { type: 'string' }, verify: { type: 'string' } } });
  const report = JSON.parse(fs.readFileSync(v.report || path.join(DEFAULT_CACHE, 'report', 'build-report.json'), 'utf8'));
  const vfile = v.verify || path.join(DEFAULT_CACHE, 'report', 'verify-linux.json');
  const verify = fs.existsSync(vfile) ? JSON.parse(fs.readFileSync(vfile, 'utf8')) : null;
  const cat = readCatalog(CATALOG);
  const tasks = loadTasks();
  const md = renderResults({ report, cat, verify, tasks });
  if (v.chart) chart(cat, tasks, path.join(ROOT, 'docs', 'curation', 'apps-per-task.png'));
  if (v.write) {
    const doc = fs.readFileSync(DOC, 'utf8');
    const a = doc.indexOf(START), b = doc.indexOf(END);
    if (a < 0 || b < 0) throw new Error(`${DOC} has no ${START} … ${END} section`);
    fs.writeFileSync(DOC, doc.slice(0, a + START.length) + '\n' + md + '\n' + doc.slice(b));
    console.error('[report] docs/CURATION.md updated');
  } else console.log(md);
}
