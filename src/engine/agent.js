// What an AI agent may do with installed apps, and how (docs/AGENT_INTERFACES.md).
// Verbs come from the signed catalog's per-app `agent` section; every app also
// gets generic ones by kind (help/run for CLIs, open_page for web apps). The
// rules below are enforced here, whatever the MCP tool hints say: inputs are
// typed and checked, files come only from the AI workspace or folders the user
// added, output goes to a fresh folder in the workspace, and apps run as an
// argument list (no shell) in the sandbox with time, size and CPU limits.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const AGENT_DEFAULTS = {
  enabled: true,
  workspace: '',        // '' → ~/AI Workspace
  folders: [],          // more folders agents may read files from
  install: 'ask',       // ask | catalog (catalog apps without asking) | off
  allow: {},            // { appId: [verb] } verbs the user turned on in sensitive apps
  anyCommand: {},       // { appId: true } the generic "run" verb without a sandbox
};

const SAFETY = new Set(['read-only', 'creates-files', 'modifies-documents', 'network', 'opens-window']);
const TYPES = new Set(['string', 'integer', 'number', 'boolean', 'array']);
const OSES = new Set(['linux', 'windows', 'mac']);
const TEMPLATE = /\{([a-z][a-z0-9_]*)((?:\|[a-z0-9]+)*)\}/g;
const OUTPUTS = new Set(['text', 'json', 'files']);
const NAME = /^[a-z][a-z0-9_]{1,40}$/;
const TEXT_CAP = 100_000;

export function agentSettings(settings) {
  return { ...AGENT_DEFAULTS, ...(settings.get().agent || {}) };
}

export function workspaceDir(settings) {
  const s = agentSettings(settings);
  return path.resolve(process.env.AAS_AGENT_WORKSPACE || s.workspace || path.join(os.homedir(), 'AI Workspace'));
}

// --- the catalog's agent section ------------------------------------------------

export function validateAgent(agent) {
  const errors = [];
  if (!agent || typeof agent !== 'object') return ['agent section is not an object'];
  if (!Array.isArray(agent.verbs)) return ['agent section has no verbs'];
  const seen = new Set();
  for (const [i, v] of agent.verbs.entries()) {
    const at = `verb ${i + 1} (${v?.name || '?'})`;
    if (!NAME.test(v?.name || '')) { errors.push(`${at}: name must be snake_case`); continue; }
    if (seen.has(v.name)) errors.push(`${at}: duplicate name`);
    seen.add(v.name);
    if (!v.summary) errors.push(`${at}: no summary`);
    if (!SAFETY.has(v.safety)) errors.push(`${at}: unknown safety "${v.safety}"`);
    const way = v.way || 'cli';
    if (way === 'cli') {
      if (v.exec !== '@launch' && !/^[\w.+-]+$/.test(v.exec || '')) errors.push(`${at}: exec must be @launch or a program name`);
      if (!Array.isArray(v.args)) errors.push(`${at}: no args`);
      if (!OUTPUTS.has(v.output || 'text')) errors.push(`${at}: unknown output`);
    } else if (way === 'url') {
      if (typeof v.url !== 'string' || !/^[#?]/.test(v.url)) errors.push(`${at}: url must start with # or ?`);
    } else errors.push(`${at}: unknown way "${way}"`);
    for (const [k, p] of Object.entries(v.input || {})) {
      if (!NAME.test(k)) errors.push(`${at}: odd input name ${k}`);
      if (!TYPES.has(p?.type)) errors.push(`${at}: input ${k} has an unknown type`);
      if (p?.format && !['file', 'uri'].includes(p.format)) errors.push(`${at}: input ${k} has an unknown format`);
    }
    for (const r of v.required || []) if (!(r in (v.input || {}))) errors.push(`${at}: required ${r} is not an input`);
    for (const ref of templateRefs([...(flatArgs(v.args || [])), v.url || ''])) {
      if (!(ref in (v.input || {})) && !['out', 'profile', 'profile_url'].includes(ref)) errors.push(`${at}: {${ref}} is not an input`);
    }
    if (v.timeoutSec != null && !(v.timeoutSec > 0 && v.timeoutSec <= 3600)) errors.push(`${at}: timeoutSec must be 1–3600`);
    for (const [os, o] of Object.entries(v.os || {})) {
      if (!OSES.has(os)) errors.push(`${at}: unknown os "${os}"`);
      if (o.exec != null && o.exec !== '@launch' && !/^[\w.+-]+$/.test(o.exec)) errors.push(`${at} on ${os}: exec must be @launch or a program name`);
      if (o.args != null && !Array.isArray(o.args)) errors.push(`${at} on ${os}: args must be a list`);
    }
  }
  return errors;
}

function flatArgs(args) {
  return args.flatMap((a) => (typeof a === 'string' ? [a] : [...(a?.if ? [a.if] : []).map((x) => `{${x}}`), ...flatArgs(a?.args || [])]));
}

function templateRefs(strings) {
  const refs = new Set();
  for (const s of strings) for (const m of String(s).matchAll(TEMPLATE)) refs.add(m[1]);
  return refs;
}

// Verbs every app gets from its kind.
function genericVerbs(app) {
  if (app.kind === 'cli') {
    return [
      {
        name: 'help', generic: true, safety: 'read-only', way: 'help',
        summary: `Show ${app.name}'s --help, parsed into options, so you can build a "run" call`,
        input: { subcommand: { type: 'string', description: 'Optional subcommand, e.g. "convert"' } },
      },
      {
        name: 'run', generic: true, safety: 'creates-files', way: 'raw', network: true,
        summary: `Run ${app.name} with any arguments. It runs in a fresh folder of the AI workspace; files it writes land there`,
        input: {
          args: { type: 'array', items: { type: 'string' }, description: 'Arguments, one per item, e.g. ["--version"]. Relative paths are inside the run folder' },
          files: { type: 'array', items: { type: 'string' }, description: 'Files from the AI workspace to copy into the run folder first' },
        },
        required: ['args'],
      },
    ];
  }
  if (app.kind === 'static' || app.kind === 'web') {
    return [{
      name: 'open_page', generic: true, safety: 'opens-window', way: 'url', url: '',
      summary: `Start ${app.name} and return its local address, for a browser-driving agent or to show the user`,
      input: { show: { type: 'boolean', description: 'Also open it in the default browser for the user' } },
    }];
  }
  return [];
}

// The verbs of one app: catalog verbs first, then generic ones (none for
// sensitive apps, where only the reviewed verbs exist).
// A verb's `os` entry replaces exec/args on that system.
export function verbsFor(app, catalogApp, settings, os = 'linux') {
  const agent = catalogApp?.agent && !validateAgent(catalogApp.agent).length ? catalogApp.agent : null;
  const allow = agentSettings(settings).allow[app?.id || catalogApp?.id] || [];
  const sensitive = Boolean(agent?.sensitive);
  const verbs = (agent?.verbs || []).map(({ os: per, check, ...v }) => ({ ...v, ...(per?.[os] || {}), check, way: v.way || 'cli', enabled: !sensitive || allow.includes(v.name) }));
  if (!sensitive && app) for (const g of genericVerbs(app)) if (!verbs.some((v) => v.name === g.name)) verbs.push({ ...g, enabled: true });
  return { sensitive, verbs };
}

// What an agent sees: a JSON schema per verb.
export function describeVerb(v) {
  const props = {};
  for (const [k, p] of Object.entries(v.input || {})) {
    const { format, ...rest } = p;
    props[k] = { ...rest, ...(format === 'file' ? { description: `${p.description || 'A file'} (a path in the AI workspace or a folder the user added)` } : {}), ...(format === 'uri' ? { format: 'uri' } : {}) };
  }
  return {
    name: v.name, summary: v.summary, summary_zh: v.summary_zh, safety: v.safety, network: Boolean(v.network), enabled: v.enabled !== false,
    ...(v.enabled === false ? { how_to_enable: 'The user can turn this on in Awesome App Store → Settings → AI agents.' } : {}),
    input: { type: 'object', properties: props, required: v.required || [], additionalProperties: false },
    output: v.way === 'url' ? 'url' : v.way === 'help' ? 'help' : v.output || 'text',
  };
}

export function searchVerbs(verbs, query) {
  const q = String(query || '').toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  if (!q.length) return verbs;
  const scored = verbs.map((v) => {
    const text = `${v.name.replace(/_/g, ' ')} ${v.summary} ${v.summary_zh || ''} ${Object.keys(v.input || {}).join(' ')}`.toLowerCase();
    return { v, n: q.filter((w) => text.includes(w)).length };
  });
  const hits = scored.filter((x) => x.n).sort((a, b) => b.n - a.n).map((x) => x.v);
  return hits.length ? hits : verbs;    // few verbs per app: show all rather than none
}

// --- inputs -----------------------------------------------------------------------

export class AgentError extends Error {
  constructor(message, code = 'invalid') { super(message); this.code = code; }
}

function within(p, dir) {
  return p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

// A file input: relative to the workspace, or absolute inside the workspace or
// an added folder (after resolving links, so a link cannot point elsewhere).
export function resolveFile(value, { workspace, folders = [] }) {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new AgentError('File path is empty');
  const p = path.resolve(workspace, value.replace(/^~(?=$|[\\/])/, os.homedir()));
  let real;
  try { real = fs.realpathSync(p); } catch { throw new AgentError(`No such file: ${value}`, 'not-found'); }
  const roots = [workspace, ...folders].map((d) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } });
  if (!roots.some((r) => within(real, r))) {
    throw new AgentError(`Agents can use files only from the AI workspace (${workspace}) or folders the user added in Settings → AI agents. Copy the file into the workspace first.`, 'outside');
  }
  if (!fs.statSync(real).isFile()) throw new AgentError(`Not a file: ${value}`);
  return real;
}

export function checkInput(verb, input = {}, ctx) {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) throw new AgentError('input must be an object');
  const spec = verb.input || {};
  const values = {};
  for (const k of Object.keys(input)) if (!(k in spec)) throw new AgentError(`Unknown input "${k}". This verb takes: ${Object.keys(spec).join(', ') || 'nothing'}`);
  for (const [k, p] of Object.entries(spec)) {
    let v = input[k] ?? p.default;
    if (v == null || v === '') {
      if ((verb.required || []).includes(k)) throw new AgentError(`Missing input "${k}"`);
      continue;
    }
    if (p.type === 'integer' || p.type === 'number') {
      v = Number(v);
      if (!Number.isFinite(v) || (p.type === 'integer' && !Number.isInteger(v))) throw new AgentError(`"${k}" must be a${p.type === 'integer' ? 'n integer' : ' number'}`);
      if ((p.minimum != null && v < p.minimum) || (p.maximum != null && v > p.maximum)) throw new AgentError(`"${k}" must be between ${p.minimum ?? '-∞'} and ${p.maximum ?? '∞'}`);
    } else if (p.type === 'boolean') {
      if (typeof v === 'string') v = v === 'true' || v === '1' || v === 'yes';
      if (typeof v !== 'boolean') throw new AgentError(`"${k}" must be true or false`);
    } else if (p.type === 'array') {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.includes('\0'))) throw new AgentError(`"${k}" must be a list of strings`);
      if (v.length > 200) throw new AgentError(`"${k}" is too long`);
    } else {
      v = String(v);
      if (v.includes('\0') || v.length > (p.maxLength || 20_000)) throw new AgentError(`"${k}" is too long or has a NUL byte`);
      if (p.enum && !p.enum.includes(v)) throw new AgentError(`"${k}" must be one of: ${p.enum.join(', ')}`);
      if (p.pattern && !new RegExp(p.pattern).test(v)) throw new AgentError(`"${k}" does not look right`);
      // a value is never an option: "--exec=…" in a URL field must not reach the app as a flag
      if (!p.dash && /^-/.test(v)) throw new AgentError(`"${k}" must not start with "-"`);
      if (p.format === 'uri' && !/^https?:\/\/[^\s]+$/i.test(v)) throw new AgentError(`"${k}" must be an http(s) address`);
      if (p.format === 'file') v = resolveFile(v, ctx);
    }
    values[k] = v;
  }
  return values;
}

// "{name}" → the value; "{x|base64}" and "{x|uri}" encode it. An arg that is
// only "{name}" for a missing optional input is dropped; { if, args } blocks
// are kept only when that input is set (and true, for booleans).
export function fillArgs(args, values, vars) {
  const all = { ...vars, ...values };
  const fill = (s) => s.replace(TEMPLATE, (_, k, encs) => {
    if (all[k] == null) throw new AgentError(`Missing input "${k}"`);
    let v = String(all[k]);
    for (const enc of encs.split('|').filter(Boolean)) {
      if (enc === 'base64') v = Buffer.from(v, 'utf8').toString('base64');
      else if (enc === 'uri') v = encodeURIComponent(v);
      else throw new AgentError(`Unknown encoding "${enc}"`);
    }
    return v;
  });
  const out = [];
  for (const a of args) {
    if (typeof a === 'string') {
      const only = a.match(/^\{([a-z][a-z0-9_]*)\}$/);
      if (only && all[only[1]] == null) continue;
      out.push(fill(a));
    } else if (a?.if) {
      const v = all[a.if];
      if (v == null || v === false || (a.equals != null && String(v) !== String(a.equals))) continue;
      out.push(...fillArgs(a.args || [], values, vars));
    }
  }
  return out;
}

// --- the run folder and what comes back ---------------------------------------------

export async function makeRunDir(workspace, verb) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const base = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${verb}`;
  await fsp.mkdir(path.join(workspace, day), { recursive: true });
  for (let i = 0; i < 100; i++) {
    const dir = path.join(workspace, day, i ? `${base}-${i + 1}` : base);
    try { await fsp.mkdir(dir); return dir; } catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  throw new AgentError('Could not make a run folder');
}

const MAGIC = [
  ['pdf', (b) => b.toString('latin1', 0, 5) === '%PDF-'],
  ['png', (b) => b.readUInt32BE(0) === 0x89504e47],
  ['jpeg', (b) => b[0] === 0xff && b[1] === 0xd8],
  ['gif', (b) => b.toString('latin1', 0, 4) === 'GIF8'],
  ['webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
  ['zip', (b) => b.readUInt32BE(0) === 0x504b0304],      // also docx, xlsx, odt…
  ['ogg', (b) => b.toString('latin1', 0, 4) === 'OggS'],
  ['mp4', (b) => b.toString('latin1', 4, 8) === 'ftyp'],
  ['webm', (b) => b.readUInt32BE(0) === 0x1a45dfa3],
  ['mp3', (b) => b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)],
];

export async function sniff(file) {
  const fd = await fsp.open(file, 'r');
  const b = Buffer.alloc(16);
  try { await fd.read(b, 0, 16, 0); } finally { await fd.close(); }
  for (const [kind, test] of MAGIC) if (test(b)) return kind;
  return /^[\x09\x0a\x0d\x20-\x7e\x80-\xff]*$/.test(b.toString('latin1')) ? 'text' : 'binary';
}

export async function listFiles(dir, { skip = [] } = {}) {
  const files = [];
  const walk = async (d, depth) => {
    if (depth > 4 || files.length > 500) return;
    for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(d, e.name);
      if (skip.includes(p)) continue;
      if (e.isDirectory()) await walk(p, depth + 1);
      else if (e.isFile()) {
        const st = await fsp.stat(p);
        files.push({ path: p, name: path.relative(dir, p), size: st.size, kind: st.size ? await sniff(p) : 'empty' });
      }
    }
  };
  await walk(dir, 0);
  return files;
}

function cap(text, n = TEXT_CAP) {
  return text.length > n ? `${text.slice(0, n)}\n…[cut: ${text.length - n} more characters; the full output is in the run folder]` : text;
}

function parseJsonOutput(text) {
  const t = text.trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { /* maybe one object per line */ }
  const lines = t.split('\n').filter((l) => l.trim());
  try { return lines.map((l) => JSON.parse(l)); } catch { return undefined; }
}

// Did the run do what the verb promises? Exit code, then files of the right kind.
export function judge(verb, res, files, values) {
  if (res.timedOut) return { ok: false, why: `It took longer than ${verb.timeoutSec || 120} s and was stopped` };
  if (res.error) return { ok: false, why: `Could not start: ${res.error}` };
  if (res.code !== 0 && !(verb.okCodes || []).includes(res.code)) return { ok: false, why: `The app exited with code ${res.code}` };
  const want = verb.expect || {};
  if (want.files) {
    const ext = want.ext ? fillArgs([want.ext], values, {})[0].toLowerCase() : null;
    const good = files.filter((f) => f.size > 0 && (!ext || f.name.toLowerCase().endsWith('.' + ext)));
    if (good.length < want.files) return { ok: false, why: `The app finished but wrote no ${ext ? '.' + ext + ' ' : ''}file` };
    if (want.kind && !good.some((f) => f.kind === want.kind)) return { ok: false, why: `The output is not a ${want.kind} file` };
  }
  if (want.stdout && !new RegExp(want.stdout).test(res.stdout)) return { ok: false, why: 'The output does not look right' };
  return { ok: true };
}

// --- activity log -------------------------------------------------------------------

export class Activity {
  constructor(dir) {
    this.file = path.join(dir, 'activity.jsonl');
    fs.mkdirSync(dir, { recursive: true });
  }

  add(entry) {
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n';
    try {
      fs.appendFileSync(this.file, line);
      if (fs.statSync(this.file).size > 2_000_000) {
        const keep = fs.readFileSync(this.file, 'utf8').trim().split('\n').slice(-1000).join('\n') + '\n';
        fs.writeFileSync(this.file, keep);
      }
    } catch { /* the log never blocks the work */ }
  }

  recent(n = 30) {
    try { return fs.readFileSync(this.file, 'utf8').trim().split('\n').slice(-n).reverse().map((l) => JSON.parse(l)); } catch { return []; }
  }
}

// Inputs as the activity log keeps them: sensitive apps keep only the names.
export function logInput(values, { sensitive }) {
  if (sensitive) return Object.keys(values);
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 200) : v]));
}

// --- approvals: an agent asks, the person answers in the store or the CLI ------------

export class Requests {
  constructor(dir) {
    this.dir = path.join(dir, 'requests');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  #file(id) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new AgentError('Unknown request');
    return path.join(this.dir, id + '.json');
  }

  create(req) {
    const r = { id: crypto.randomUUID(), at: new Date().toISOString(), status: 'pending', ...req };
    fs.writeFileSync(this.#file(r.id), JSON.stringify(r, null, 2));
    return r;
  }

  get(id) {
    try { return JSON.parse(fs.readFileSync(this.#file(id), 'utf8')); } catch { return null; }
  }

  // All of the last day, oldest first; older ones are deleted.
  list() {
    const out = [];
    for (const f of fs.readdirSync(this.dir).filter((x) => x.endsWith('.json'))) {
      const r = this.get(f.slice(0, -5));
      if (!r) continue;
      if (Date.now() - Date.parse(r.at) > 86_400_000) { fs.rmSync(path.join(this.dir, f), { force: true }); continue; }
      out.push(r);
    }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }

  pending() {
    return this.list().filter((r) => r.status === 'pending');
  }

  // An answer counts once: the next install asks again.
  use(id) {
    const r = this.get(id);
    if (r) fs.writeFileSync(this.#file(id), JSON.stringify({ ...r, used: true }, null, 2));
  }

  answer(id, allow, by = 'store') {
    const r = this.get(id);
    if (!r) throw new AgentError('Unknown request');
    if (r.status !== 'pending') return r;
    const done = { ...r, status: allow ? 'allowed' : 'denied', answeredAt: new Date().toISOString(), by };
    fs.writeFileSync(this.#file(id), JSON.stringify(done, null, 2));
    return done;
  }

  async wait(id, ms, { signal, onTick } = {}) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms && !signal?.aborted) {
      const r = this.get(id);
      if (r && r.status !== 'pending') return r;
      onTick?.(Date.now() - t0);
      await new Promise((res) => setTimeout(res, 500));
    }
    return this.get(id);
  }
}

export function profileUrl(dir) {
  return pathToFileURL(dir).href;
}

export { cap, parseJsonOutput };
