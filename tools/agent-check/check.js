#!/usr/bin/env node
// Nightly check of the agent verbs: install every catalog app that has verbs
// into a throwaway store, run each verb's `check` with a small real task, and
// judge the result by what came out (file type, page, text), as the install
// checks do. A verb that fails here should be hidden from agents.
//
//   node tools/agent-check/check.js --catalog catalog [--unsigned] [--apps a,b]
//        [--home DIR] [--json report.json] [--md report.md] [--no-fail]
//
// --unsigned reads a curated.json that is not signed yet (the nightly build
// checks before it signs). Uses at most 2 cores, like the store.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Engine } from '../../src/engine/index.js';
import { shownHere } from '../../src/engine/curated.js';

const FIXTURES = {
  'hello.txt': 'Hello from the Awesome App Store agent check.\nSecond line.\n',
  'hello.html': '<!doctype html><html><body><h1>Hello</h1><p>From the agent check.</p></body></html>\n',
  'hello.csv': 'name,count\napples,3\npears,5\n',
};

function args(argv) {
  const o = { catalog: 'catalog', unsigned: false, apps: null, home: null, json: null, md: null, fail: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--catalog') o.catalog = argv[++i];
    else if (a === '--unsigned') o.unsigned = true;
    else if (a === '--apps') o.apps = argv[++i].split(',');
    else if (a === '--home') o.home = argv[++i];
    else if (a === '--json') o.json = argv[++i];
    else if (a === '--md') o.md = argv[++i];
    else if (a === '--no-fail') o.fail = false;
    else throw new Error(`Unknown option ${a}`);
  }
  return o;
}

// The engine reads only signed catalogs: sign an unsigned one with a throwaway key.
function signedCopy(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const bytes = fs.readFileSync(path.join(src, 'curated.json'));
  fs.writeFileSync(path.join(dest, 'curated.json'), bytes);
  fs.writeFileSync(path.join(dest, 'curated.json.sig'), crypto.sign(null, bytes, privateKey).toString('base64'));
  fs.writeFileSync(path.join(dest, 'catalog-key.pub.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  for (const f of ['tasks.json']) if (fs.existsSync(path.join(src, f))) fs.copyFileSync(path.join(src, f), path.join(dest, f));
  return dest;
}

function fixtureInput(input, ws) {
  return Object.fromEntries(Object.entries(input || {}).map(([k, v]) => {
    const m = typeof v === 'string' && v.match(/^@fixture\/([\w.-]+)$/);
    if (!m) return [k, v];
    if (!(m[1] in FIXTURES)) throw new Error(`No fixture ${m[1]}`);
    const p = path.join(ws, 'fixtures', m[1]);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, FIXTURES[m[1]]);
    return [k, p];
  }));
}

// What the check asks for, on top of the verb's own expectations (already in r.ok).
export async function meets(expect = {}, r) {
  if (!r.ok) return { ok: false, why: r.why || r.error || 'failed' };
  const text = typeof r.output === 'string' ? r.output : JSON.stringify(r.output ?? '', null, 1);
  if (expect.stdout && !new RegExp(expect.stdout, 'm').test(text)) return { ok: false, why: `output does not match /${expect.stdout}/` };
  const files = r.files || [];
  if (expect.files && files.filter((f) => f.size > 0).length < expect.files) return { ok: false, why: 'no output file' };
  if (expect.kind && !files.some((f) => f.kind === expect.kind)) return { ok: false, why: `no ${expect.kind} file (got ${files.map((f) => f.kind).join(', ') || 'none'})` };
  if (expect.page) {
    const res = await fetch(r.url.split('#')[0]).catch((err) => ({ ok: false, status: err.message }));
    if (!res.ok) return { ok: false, why: `page did not load (${res.status})` };
    if (!(await res.text()).includes(expect.page)) return { ok: false, why: `page has no "${expect.page}"` };
  }
  return { ok: true };
}

export async function checkCatalog(o, log = console.log) {
  const home = o.home ? path.resolve(o.home) : fs.mkdtempSync(path.join(os.tmpdir(), 'aas-agent-check-'));
  const catalogDir = o.unsigned ? signedCopy(path.resolve(o.catalog), path.join(home, 'catalog')) : path.resolve(o.catalog);
  const ws = path.join(home, 'workspace');
  process.env.AAS_NO_OPEN = '1';
  const engine = new Engine({ root: path.join(home, 'store'), catalogDir });
  const cat = engine.curatedStore.current;
  if (!cat) throw new Error(`No usable catalog in ${catalogDir}: ${engine.curatedStore.error}`);
  const apps = cat.apps.filter((a) => a.agent?.verbs?.some((v) => v.check) && (!o.apps || o.apps.includes(a.id)));
  // the check may install catalog apps and use every verb, sensitive ones included
  const allow = Object.fromEntries(apps.filter((a) => a.agent.sensitive).map((a) => [a.id, a.agent.verbs.map((v) => v.name)]));
  engine.settings.set({ cpuCores: 2, agent: { install: 'catalog', workspace: ws, allow } });
  const results = [];
  for (const a of apps) {
    const base = { app: a.id, name: a.name, os: engine.os };
    if (!shownHere(cat, a, engine.os)) { results.push({ ...base, verb: '*', ok: null, why: 'no verified install for this OS' }); continue; }
    log(`== ${a.name}: install`);
    const inst = await engine.agent.install(a.id, { waitMs: 30 * 60_000, client: 'agent-check' });
    if (inst.status !== 'installed') {
      for (const v of a.agent.verbs.filter((x) => x.check)) results.push({ ...base, verb: v.name, ok: false, why: `install ${inst.status}: ${inst.why || ''}` });
      continue;
    }
    for (const v of a.agent.verbs.filter((x) => x.check)) {
      const t0 = Date.now();
      let r;
      try {
        r = await engine.agent.run(a.id, v.name, fixtureInput(v.check.input, ws), { client: 'agent-check' });
      } catch (err) {
        r = { ok: false, error: err.message };
      }
      const m = await meets(v.check.expect, r);
      const row = { ...base, verb: v.name, ok: m.ok, seconds: Math.round((Date.now() - t0) / 100) / 10, ...(m.ok ? {} : { why: m.why }) };
      log(`   ${m.ok ? 'ok  ' : 'FAIL'} ${v.name} (${row.seconds} s)${m.ok ? '' : ': ' + m.why}`);
      results.push(row);
    }
  }
  await engine.shutdown();
  return { at: new Date().toISOString(), os: engine.os, catalog: cat.generatedAt, results };
}

export function markdown(report) {
  const icon = (ok) => (ok === null ? '–' : ok ? '✅' : '❌');
  const lines = [
    `# Agent verb check (${report.os}, ${report.at.slice(0, 16).replace('T', ' ')} UTC)`,
    '',
    `Catalog of ${report.catalog}. Each verb ran once with a small real task in a fresh store, sandboxed where the OS has one.`,
    '',
    '| App | Verb | Result | Time | Why |',
    '|---|---|---|---|---|',
    ...report.results.map((r) => `| ${r.name} | \`${r.verb}\` | ${icon(r.ok)} | ${r.seconds != null ? r.seconds + ' s' : ''} | ${r.why || ''} |`),
    '',
    `${report.results.filter((r) => r.ok).length} of ${report.results.filter((r) => r.ok !== null).length} passed.`,
  ];
  return lines.join('\n') + '\n';
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const o = args(process.argv.slice(2));
  checkCatalog(o).then((report) => {
    if (o.json) fs.writeFileSync(o.json, JSON.stringify(report, null, 2));
    const md = markdown(report);
    if (o.md) fs.writeFileSync(o.md, md);
    console.log('\n' + md);
    if (o.fail && report.results.some((r) => r.ok === false)) process.exitCode = 1;
  }).catch((err) => { console.error(err.stack || err.message); process.exitCode = 2; });
}
