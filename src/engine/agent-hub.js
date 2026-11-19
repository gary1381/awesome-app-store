// The agent layer's entry points, shared by the MCP server, `aas do` and the
// store's Settings → AI agents panel. Rules live in agent.js; this file joins
// them to the engine (library, catalog, installer, runner).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  AgentError, Activity, Requests, agentSettings, workspaceDir, verbsFor, describeVerb, searchVerbs, checkInput,
  fillArgs, makeRunDir, listFiles, judge, cap, parseJsonOutput, logInput, profileUrl, resolveFile, AGENT_DEFAULTS,
} from './agent.js';
import { shownHere, matchQuery } from './curated.js';
import { sandboxAvailable } from './sandbox.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'aas.js');

export class AgentHub {
  constructor(engine) {
    this.e = engine;
    this.dir = path.join(engine.paths.root, 'agent');
    this.activity = new Activity(this.dir);
    this.requests = new Requests(this.dir);
    this.installs = new Map();     // appId → promise, so a second install_app call joins the first
  }

  get settings() { return agentSettings(this.e.settings); }
  get workspace() { return workspaceDir(this.e.settings); }

  #on() {
    if (!this.settings.enabled) throw new AgentError('AI agents are turned off in Awesome App Store → Settings → AI agents.', 'off');
  }

  #catalogApp(id) {
    return this.e.curatedStore.get(id) || null;
  }

  #verbs(app, cat) {
    return verbsFor(app, cat, this.e.settings, this.e.os);
  }

  // One line per app for find_app / list_apps.
  #brief(installed, cat) {
    const { verbs, sensitive } = this.#verbs(installed, cat);
    const src = installed || cat;
    return {
      app: src.id, name: src.name, summary: cat?.summary || installed?.description || '',
      kind: installed?.kind || cat?.kind, installed: Boolean(installed), version: installed?.version || null,
      verbs: verbs.map((v) => v.name), ...(sensitive ? { sensitive: true } : {}),
    };
  }

  // --- discovery ----------------------------------------------------------------

  find(query, { limit = 8 } = {}) {
    this.#on();
    const cat = this.e.curatedStore.current;
    const results = [];
    const seen = new Set();
    if (cat) {
      // verbs are part of what an app is for: "convert to pdf" finds LibreOffice
      const shown = cat.apps.filter((a) => shownHere(cat, a, this.e.os)).map((a) => ({
        ...a, summary: `${a.summary || ''} ${(a.agent?.verbs || []).map((v) => `${v.name.replace(/_/g, ' ')} ${v.summary}`).join(' ')}`,
      }));
      for (const id of matchQuery(query, this.e.curatedStore.tasks, shown).apps) {
        const a = this.#catalogApp(id);
        results.push(this.#brief(this.e.library.get(id), a));
        seen.add(id);
      }
    }
    const words = String(query || '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    for (const app of this.e.library.all()) {
      if (seen.has(app.id)) continue;
      const text = `${app.id} ${app.name} ${app.description || ''}`.toLowerCase();
      if (words.some((w) => text.includes(w))) results.push(this.#brief(app, this.#catalogApp(app.id)));
    }
    results.sort((a, b) => Number(b.installed) - Number(a.installed));
    return { query, apps: results.slice(0, limit), note: results.length ? undefined : 'Nothing matched. Try other words, or list_apps for what is installed.' };
  }

  list() {
    this.#on();
    return {
      workspace: this.workspace,
      apps: this.e.library.all().map((app) => this.#brief(app, this.#catalogApp(app.id))),
    };
  }

  tools(id, query) {
    this.#on();
    const app = this.e.library.get(id);
    const cat = this.#catalogApp(id);
    if (!app && !cat) throw new AgentError(`No app "${id}". Use find_app to look one up.`, 'not-found');
    const { verbs, sensitive } = this.#verbs(app, cat);
    return {
      app: (app || cat).id, name: (app || cat).name, installed: Boolean(app),
      ...(app ? {} : { note: 'Not installed yet: call install_app first.' }),
      ...(sensitive ? { sensitive: true, why_sensitive: cat?.agent?.why_sensitive } : {}),
      workspace: this.workspace,
      verbs: searchVerbs(verbs, query).map(describeVerb),
    };
  }

  // --- doing ------------------------------------------------------------------------

  async run(id, verbName, input = {}, { client = 'agent', signal } = {}) {
    this.#on();
    const app = this.e.library.get(id);
    const cat = this.#catalogApp(id);
    if (!app) throw new AgentError(cat ? `${cat.name} is not installed. Call install_app first.` : `No app "${id}" is installed.`, 'not-installed');
    const { verbs, sensitive } = this.#verbs(app, cat);
    const verb = verbs.find((v) => v.name === verbName);
    if (!verb) throw new AgentError(`${app.name} has no verb "${verbName}". It has: ${verbs.map((v) => v.name).join(', ') || 'none'}.`, 'not-found');
    if (!verb.enabled) throw new AgentError(`"${verb.name}" is off for agents. ${describeVerb(verb).how_to_enable}`, 'off');
    const ctx = { workspace: this.workspace, folders: this.settings.folders };
    const values = checkInput(verb, input, ctx);
    const t0 = Date.now();
    let result;
    try {
      if (verb.way === 'help') result = await this.#help(app, values);
      else if (verb.way === 'url') result = await this.#url(app, verb, values);
      else if (verb.way === 'raw') result = await this.#raw(app, verb, values, ctx, signal);
      else result = await this.#cli(app, verb, values, signal);
    } catch (err) {
      this.activity.add({ client, app: app.id, verb: verb.name, input: logInput(values, { sensitive }), ok: false, error: err.message.slice(0, 300), ms: Date.now() - t0 });
      this.#changed();
      throw err;
    }
    this.activity.add({
      client, app: app.id, verb: verb.name, input: logInput(values, { sensitive }), ok: result.ok, ms: Date.now() - t0,
      ...(result.folder ? { folder: result.folder } : {}), ...(result.files ? { files: result.files.length } : {}), ...(result.ok ? {} : { error: result.why }),
    });
    this.e.library.update(app.id, { lastUsedAt: Date.now() });
    this.#changed();
    return result;
  }

  #program(app, name) {
    if (name === '@launch') return app.launch.command[0];
    const ap = this.e.paths.app(app.id);
    const want = new Set([name, name + '.exe']);
    const hit = (app.launch.commands || []).find((c) => want.has(path.basename(c)));
    if (hit) return hit;
    for (const n of want) if (fs.existsSync(path.join(ap.bin, n))) return path.join('bin', n);
    const stack = [[ap.pkg, 0]];
    while (stack.length) {
      const [d, depth] = stack.pop();
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isFile() && want.has(e.name)) return path.relative(ap.dir, p);
        if (e.isDirectory() && depth < 6) stack.push([p, depth + 1]);
      }
    }
    throw new AgentError(`${app.name} has no program called ${name}`, 'broken');
  }

  async #cli(app, verb, values, signal) {
    const ap = this.e.paths.app(app.id);
    const folder = await makeRunDir(this.workspace, verb.name);
    const profile = path.join(ap.data, 'agent-profile');
    await fsp.mkdir(profile, { recursive: true });
    const args = fillArgs(verb.args, values, { out: folder, profile, profile_url: profileUrl(profile) });
    const files = Object.entries(verb.input || {}).filter(([k, p]) => p.format === 'file' && values[k]).map(([k]) => values[k]);
    // read-only inputs first, then the writable run folder on top (bwrap mounts in order)
    const grants = [...files.map((f) => ({ path: f, write: false })), { path: folder, write: true }];
    const res = await this.e.runner.capture(app, {
      args, command: this.#program(app, verb.exec || '@launch'), grants, cwd: folder,
      network: Boolean(verb.network), timeoutMs: (verb.timeoutSec || 120) * 1000, signal,
    });
    return this.#result(app, verb, values, res, folder);
  }

  async #raw(app, verb, values, ctx, signal) {
    const sandboxed = sandboxAvailable(this.e.tools) && this.e.settings.get().sandbox !== false && app.sandbox !== false;
    if (!sandboxed && !this.settings.anyCommand[app.id]) {
      throw new AgentError(`Running any ${app.name} command needs the sandbox, which this computer does not have. The user can allow it for this app in Settings → AI agents; until then use the app's own verbs.`, 'off');
    }
    const folder = await makeRunDir(this.workspace, verb.name);
    for (const f of values.files || []) await fsp.copyFile(resolveFile(f, ctx), path.join(folder, path.basename(f)));
    const res = await this.e.runner.capture(app, {
      args: values.args, grants: [{ path: folder, write: true }], cwd: folder, network: true, timeoutMs: 300_000, signal,
    });
    return this.#result(app, { ...verb, output: 'text' }, values, res, folder);
  }

  async #result(app, verb, values, res, folder) {
    const files = await listFiles(folder);
    const verdict = judge(verb, res, files, values);
    let output = res.stdout;
    if (verb.output === 'json') {
      output = parseJsonOutput(res.stdout);
      if (output === undefined && verdict.ok) Object.assign(verdict, { ok: false, why: 'The app did not answer with JSON' });
    } else {
      output = cap(res.stdout.trim());
      if (output.length < res.stdout.trim().length) await fsp.writeFile(path.join(folder, 'output.txt'), res.stdout);
    }
    const kept = await listFiles(folder);
    if (!kept.length) await fsp.rm(folder, { recursive: true, force: true });
    return {
      ok: verdict.ok, app: app.id, verb: verb.name, ...(verdict.ok ? {} : { why: verdict.why }),
      output: output === '' ? undefined : output,
      files: kept.map((f) => ({ path: f.path, name: f.name, size: f.size, kind: f.kind })),
      folder: kept.length ? folder : undefined,
      exitCode: res.code, seconds: Math.round(res.ms / 100) / 10, sandboxed: res.sandboxed,
      ...(verdict.ok ? {} : { stderr: cap(res.stderr.trim().split('\n').slice(-25).join('\n'), 4000) || undefined }),
      ...(res.truncated ? { note: 'The output was very long and was cut' } : {}),
    };
  }

  async #help(app, values) {
    const f = await this.e.cliHelp(app.id, values.subcommand ? values.subcommand.split(/\s+/) : []);
    const s = f.schema;
    return {
      ok: true, app: app.id, verb: 'help', usage: s.usage, about: s.description,
      options: s.options.map((o) => ({ flags: o.flags, value: o.valueName || undefined, type: o.type, choices: o.choices?.length ? o.choices : undefined, about: o.description.slice(0, 160) })),
      positionals: s.positionals, subcommands: s.commands.map((c) => ({ name: c.name, about: c.description })),
      help: cap(f.helpText, 20_000),
    };
  }

  // A local web app: start it once, then hand back its address (plus the verb's
  // #fragment); show: true also opens it for the person.
  async #url(app, verb, values) {
    const base = await this.#running(app);
    const url = base + (verb.url ? fillArgs([verb.url], values, {})[0] : '');
    if (values.show) openExternal(url);
    return { ok: true, app: app.id, verb: verb.name, url, note: 'The page runs on this computer for as long as this agent connection is open.' };
  }

  async #running(app) {
    const live = this.e.runner.list().find((r) => r.appId === app.id && r.status === 'ready' && r.url);
    if (live) return live.url;
    const run = await this.e.runner.start(app);
    for (let i = 0; i < 180 && !this.e.runner.list().find((r) => r.runId === run.runId && r.url); i++) await new Promise((r) => setTimeout(r, 500));
    const ready = this.e.runner.list().find((r) => r.runId === run.runId && r.url);
    if (!ready) throw new AgentError(`${app.name} did not start`, 'broken');
    return ready.url;
  }

  // For the person: a desktop window, or the web page in their browser.
  async open(id, { file, client = 'agent' } = {}) {
    this.#on();
    const app = this.e.library.get(id);
    if (!app) throw new AgentError('Not installed. Call install_app first.', 'not-installed');
    const sensitive = Boolean(this.#catalogApp(id)?.agent?.sensitive);
    let real = null;
    if (file) {
      if (sensitive) throw new AgentError(`Agents cannot open files in ${app.name}.`, 'off');
      real = resolveFile(file, { workspace: this.workspace, folders: this.settings.folders });
    }
    let out;
    if (app.kind === 'cli') out = { ok: true, app: app.id, note: `${app.name} is a command-line app: use app_tools and app_run.` };
    else if (app.kind === 'gui') {
      await this.e.runner.start(app, { args: real ? [real] : [] });
      out = { ok: true, app: app.id, opened: 'window', ...(real ? { file: real } : {}) };
    } else {
      const url = await this.#running(app);
      openExternal(url);
      out = { ok: true, app: app.id, opened: 'browser', url };
    }
    this.e.library.update(app.id, { lastUsedAt: Date.now() });
    this.activity.add({ client, app: app.id, verb: 'open_app', ok: true, ...(real && !sensitive ? { input: { file: real } } : {}) });
    this.#changed();
    return out;
  }

  // Catalog apps only, and the person agrees first unless they said agents
  // may install catalog apps on their own. ask(req) is the agent client's own
  // way to ask (MCP elicitation); without it the store window and `aas agent`
  // show the request. Waits up to waitMs, then reports "installing".
  async install(id, { client = 'agent', ask = null, onProgress = () => {}, waitMs = 90_000, signal } = {}) {
    this.#on();
    const cat = this.e.curatedStore.current;
    const a = this.#catalogApp(id);
    if (!a || !cat || !shownHere(cat, a, this.e.os)) {
      throw new AgentError('Agents can install only apps from the store\'s catalog that work on this computer. Use find_app to see them, or ask the user to install it in Awesome App Store.', 'not-in-catalog');
    }
    const have = this.e.library.get(a.id);
    if (have && !this.installs.has(a.id)) return { ok: true, status: 'installed', app: a.id, name: a.name, version: have.version, verbs: this.#verbs(have, a).verbs.map((v) => v.name) };
    if (!this.installs.has(a.id)) {
      const policy = this.settings.install;
      if (policy === 'off') throw new AgentError('The user has not allowed agents to install apps. Ask them to install it in Awesome App Store.', 'off');
      if (policy !== 'catalog') {
        const answer = await this.#approve({ kind: 'install', app: a.id, appName: a.name, client }, { ask, waitMs: Math.min(waitMs, 60_000), signal, onProgress });
        if (answer.status === 'denied') {
          this.activity.add({ client, app: a.id, verb: 'install_app', ok: false, error: 'the user said no' });
          return { ok: false, status: 'denied', app: a.id, note: 'The user said no. Do not ask again for this task.' };
        }
        if (answer.status !== 'allowed') {
          return {
            ok: false, status: 'waiting-for-user', app: a.id, request: answer.id,
            note: `The user needs to approve this in the Awesome App Store window, or in a terminal with: aas agent allow ${answer.id}. Then call install_app again.`,
          };
        }
      }
      const job = this.e.installCurated(a.id).finally(() => this.installs.delete(a.id));
      job.catch(() => {});
      this.installs.set(a.id, job);
      this.activity.add({ client, app: a.id, verb: 'install_app', ok: true, note: 'started' });
      this.#changed();
    }
    const job = this.installs.get(a.id);
    const listen = (e) => { if (e.channel === 'job' && e.appId === a.id && e.type === 'step') onProgress({ progress: e.index + 1, total: e.total + 1, message: e.text }); };
    this.e.on('event', listen);
    try {
      let timer;
      const done = await Promise.race([job.then((app) => ({ app })), new Promise((r) => { timer = setTimeout(() => r(null), waitMs); })]).finally(() => clearTimeout(timer));
      if (!done) return { ok: true, status: 'installing', app: a.id, note: 'Still installing. Call install_app again in a minute to see when it is done.' };
      return { ok: true, status: 'installed', app: a.id, name: a.name, version: done.app.version, verbs: this.#verbs(done.app, a).verbs.map((v) => v.name) };
    } catch (err) {
      return { ok: false, status: 'failed', app: a.id, why: err.message.split('\n')[0], code: err.code };
    } finally {
      this.e.off('event', listen);
    }
  }

  // One recent answer for the same app counts, so "call again" works.
  async #approve(req, { ask, waitMs, signal, onProgress }) {
    const recent = this.requests.list().find((r) => r.app === req.app && r.kind === req.kind && r.status !== 'pending' && Date.now() - Date.parse(r.answeredAt || r.at) < 600_000 && !r.used);
    if (recent) { this.requests.use(recent.id); return recent; }
    let r = this.requests.list().find((x) => x.app === req.app && x.kind === req.kind && x.status === 'pending') || this.requests.create(req);
    this.#changed();
    if (ask) {
      const said = await ask({ ...r, message: `${req.client} wants to install ${req.appName} from the Awesome App Store catalog. Allow?` }).catch(() => null);
      if (said === true || said === false) r = this.requests.answer(r.id, said, 'agent-client');
    }
    if (r.status === 'pending') {
      onProgress({ message: `Waiting for the user to allow installing ${req.appName}` });
      r = await this.requests.wait(r.id, waitMs, { signal });
    }
    if (r.status !== 'pending') this.requests.use(r.id);
    this.#changed();
    return r;
  }

  // --- the person's side (Settings → AI agents, `aas agent`) ---------------------------

  status() {
    const s = this.settings;
    const sensitiveApps = this.e.library.all().map((app) => ({ app, cat: this.#catalogApp(app.id) })).filter((x) => x.cat?.agent?.sensitive).map(({ app, cat }) => ({
      app: app.id, name: app.name, why: cat.agent.why_sensitive,
      verbs: cat.agent.verbs.map((v) => ({ name: v.name, summary: v.summary, summary_zh: v.summary_zh, on: (s.allow[app.id] || []).includes(v.name) })),
    }));
    return {
      ...s, workspace: this.workspace, defaults: AGENT_DEFAULTS,
      sandbox: sandboxAvailable(this.e.tools) && this.e.settings.get().sandbox !== false,
      sensitiveApps, requests: this.requests.pending(), activity: this.activity.recent(30), connect: connectInfo(this.e.paths.root),
    };
  }

  setSettings(patch = {}) {
    const cur = this.settings;
    const next = { ...cur };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.workspace === 'string') next.workspace = patch.workspace.trim() && path.isAbsolute(patch.workspace.trim()) ? patch.workspace.trim() : '';
    if (['ask', 'catalog', 'off'].includes(patch.install)) next.install = patch.install;
    if (Array.isArray(patch.folders)) next.folders = patch.folders.map(String).filter((f) => path.isAbsolute(f) && f !== '/' && path.resolve(f) !== path.resolve(process.env.HOME || '/')).slice(0, 20);
    if (patch.allow && typeof patch.allow === 'object') {
      const { app, verb, on } = patch.allow;
      const cat = this.#catalogApp(app);
      if (!cat?.agent?.verbs?.some((v) => v.name === verb)) throw new AgentError('Unknown verb');
      const list = new Set(cur.allow[app] || []);
      if (on) list.add(verb); else list.delete(verb);
      next.allow = { ...cur.allow, [app]: [...list] };
    }
    if (patch.anyCommand && typeof patch.anyCommand === 'object') next.anyCommand = { ...cur.anyCommand, [patch.anyCommand.app]: Boolean(patch.anyCommand.on) };
    const { defaults, ...keep } = next;
    this.e.settings.set({ agent: keep });
    return this.status();
  }

  answer(id, allow) {
    const r = this.requests.answer(id, Boolean(allow));
    this.#changed();
    return r;
  }

  #changed() {
    this.e.emit('event', { channel: 'agent', type: 'changed' });
  }

  // The store window shows a banner while a request waits; requests come from
  // other processes, so look at the folder every 2 s.
  watch() {
    if (this.timer) return;
    let last = '';
    this.timer = setInterval(() => {
      let now = '';
      try { now = this.requests.pending().map((r) => r.id).join(','); } catch { return; }
      if (now !== last) { last = now; this.#changed(); }
    }, 2000);
    this.timer.unref?.();
  }
}

export function openExternal(url) {
  if (process.env.AAS_NO_OPEN) return;
  const [cmd, ...args] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : ['xdg-open', url];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* no opener */ }
}

// How to plug the store into an agent: the command that starts the MCP server.
export function connectInfo(home) {
  const electron = Boolean(process.versions.electron);
  const appImage = electron && process.env.APPIMAGE;     // its mount path changes each start: call the AppImage
  const command = appImage || process.execPath;
  const args = appImage ? ['--aas-mcp'] : [CLI, 'mcp'];
  const env = { ...(electron && !appImage ? { ELECTRON_RUN_AS_NODE: '1' } : {}), ...(process.env.AAS_HOME ? { AAS_HOME: home } : {}) };
  const q = (s) => (/^[\w./:=@-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  const envFlags = Object.entries(env).map(([k, v]) => `-e ${k}=${q(v)}`).join(' ');
  const toml = [
    '[mcp_servers.awesome-app-store]',
    `command = ${JSON.stringify(command)}`,
    `args = ${JSON.stringify(args)}`,
    ...(Object.keys(env).length ? [`env = { ${Object.entries(env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')} }`] : []),
  ].join('\n');
  return {
    command, args, env,
    claudeCode: `claude mcp add awesome-app-store ${envFlags ? envFlags + ' ' : ''}-- ${[command, ...args].map(q).join(' ')}`,
    codex: toml,
    json: JSON.stringify({ mcpServers: { 'awesome-app-store': { command, args, ...(Object.keys(env).length ? { env } : {}) } } }, null, 2),
    cli: appImage ? `ELECTRON_RUN_AS_NODE=1 ${q(process.execPath)} ${q(CLI)}` : `${electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}${[command, CLI].map(q).join(' ')}`,
  };
}
