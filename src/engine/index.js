// Engine facade: every method the UI or the CLI can call, plus one event stream
// ('event' → { channel: 'job' | 'run', ... }).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { Paths, appDirName } from './paths.js';
import { GitHub, parseRepoRef } from './github.js';
import { probe } from './probe.js';
import { planCandidates } from './strategies.js';
import { describeStep, describeLaunch, validateRecipe } from './recipe.js';
import { Installer } from './installer.js';
import { Runner } from './runner.js';
import { Library, Settings } from './library.js';
import { detectTools, run } from './tools.js';
import { trustReport } from './trust.js';
import { loadCatalog, looksLikeList, parseAwesomeList } from './catalog.js';
import { parseHelp, buildArgv, isMetaOption } from './helpparse.js';
import { grantsForArgs, sandboxAvailable } from './sandbox.js';
import { currentPlatform, platformLabel } from './platform.js';
import { execFile } from 'node:child_process';
import { Curated, osKey, platformStatus, shownHere, matchQuery } from './curated.js';
import { promisify } from 'node:util';
import { AgentHub } from './agent-hub.js';

export class Engine extends EventEmitter {
  constructor({ root, catalogDir = process.env.AAS_CATALOG_DIR || null } = {}) {
    super();
    this.paths = new Paths(root).ensure();
    this.settings = new Settings(this.paths.settings);
    this.library = new Library(this.paths.library);
    this.tools = detectTools(this.paths);
    this.gh = new GitHub({ cacheDir: this.paths.cache, token: this.#token() });
    this.installer = new Installer({ paths: this.paths, gh: this.gh, tools: this.tools, settings: this.settings });
    this.runner = new Runner({ paths: this.paths, tools: this.tools, settings: this.settings });
    this.runner.on('run', (e) => this.emit('event', { channel: 'run', ...e }));
    this.jobs = new Map();
    this.factsCache = new Map();
    this.ghReady = this.#loadGhLogin();
    this.curatedStore = new Curated({ cacheDir: this.paths.cache, catalogDir });
    this.curatedStore.load();
    this.os = osKey(currentPlatform());
    this.agent = new AgentHub(this);
  }

  #ghToken = null;

  #token() {
    return this.settings.get().githubToken || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || this.#ghToken || null;
  }

  #tokenSource() {
    if (this.settings.get().githubToken) return 'settings';
    if (process.env.GITHUB_TOKEN || process.env.GH_TOKEN) return 'env';
    return this.#ghToken ? 'gh' : null;
  }

  // The GitHub CLI's token, asked for at start when the user opted in. It is
  // kept in memory and sent only to api.github.com, never written to disk.
  async #loadGhLogin() {
    this.#ghToken = null;
    if (this.settings.get().useGhLogin && this.tools.gh) {
      try {
        const { stdout } = await promisify(execFile)(this.tools.gh, ['auth', 'token', '--hostname', 'github.com'], { timeout: 8000 });
        this.#ghToken = stdout.trim() || null;
      } catch { /* not signed in */ }
    }
    this.gh.token = this.#token();
    return Boolean(this.#ghToken);
  }

  // --- discovery --------------------------------------------------------------

  status() {
    const plat = currentPlatform();
    return {
      platform: plat,
      platformLabel: platformLabel(plat),
      tools: Object.fromEntries(Object.entries(this.tools).map(([k, v]) => [k, Boolean(v)])),
      sandbox: sandboxAvailable(this.tools) && this.settings.get().sandbox !== false,
      rate: this.gh.rate,
      dataDir: this.paths.root,
      downloadsDir: ['Downloads', '下载'].map((d) => path.join(os.homedir(), d)).find((d) => fs.existsSync(d)) || os.homedir(),
      installed: this.library.all().length,
    };
  }

  home() {
    return { catalog: loadCatalog(), awesomeLists: this.settings.get().awesomeLists };
  }

  async search(query, page = 1) {
    const ref = parseRepoRef(query);
    if (ref && /github\.com|^[\w.-]+\/[\w.-]+$/.test(query.trim())) return { direct: ref, items: [] };
    await this.ghReady;
    const res = await this.gh.search(query, { page });
    for (const r of res.items) this.gh.seedRepo(r);
    return {
      total: res.total_count,
      items: res.items.map((r) => ({
        owner: r.owner.login, repo: r.name, name: r.name, description: r.description || '', stars: r.stargazers_count,
        language: r.language, topics: r.topics || [], avatar: r.owner.avatar_url, pushedAt: r.pushed_at, license: r.license?.spdx_id || null,
        ...(looksLikeList(r.name, r.topics || []) ? { list: true } : {}),
      })),
    };
  }

  async awesomeList(input) {
    const ref = parseRepoRef(input);
    if (!ref) throw new Error('Give an awesome list as owner/repo or a GitHub link');
    await this.ghReady;
    const info = await this.gh.repo(ref.owner, ref.repo);
    let md = null;
    for (const name of ['README.md', 'readme.md', 'Readme.md', 'README.markdown', 'README']) {
      md = await this.gh.raw(info.owner.login, info.name, info.default_branch, name);
      if (md) break;
    }
    if (!md) throw new Error('That repo has no README to read a list from');
    const sections = parseAwesomeList(md, { self: `${info.owner.login}/${info.name}` });
    return {
      owner: info.owner.login, repo: info.name, description: info.description, stars: info.stargazers_count,
      sections, count: sections.reduce((n, s) => n + s.items.length, 0),
    };
  }

  async facts(owner, repo, { fresh = false } = {}) {
    const key = `${owner}/${repo}`.toLowerCase();
    const hit = this.factsCache.get(key);
    if (hit && !fresh && Date.now() - hit.fetchedAt < 10 * 60_000) return hit;
    await this.ghReady;
    const f = await probe(this.gh, owner, repo, { fresh });
    this.factsCache.set(key, f);
    this.factsCache.set(f.id, f);
    return f;
  }

  async details(input) {
    const ref = parseRepoRef(input);
    if (!ref) throw new Error(`"${input}" is not a GitHub repo`);
    const facts = await this.facts(ref.owner, ref.repo);
    const override = this.#sharedRecipe(facts.id);
    const candidates = await planCandidates(facts, { gh: this.gh, tools: this.tools, override });
    const sandbox = sandboxAvailable(this.tools) && this.settings.get().sandbox !== false;
    // An awesome list (or any README that is mostly links to repos) is a shelf, not an app.
    let list = null;
    if (facts.readme && (looksLikeList(facts.repo, facts.info.topics) || !candidates.some((c) => c.available))) {
      const count = parseAwesomeList(facts.readme, { self: facts.id }).reduce((n, s) => n + s.items.length, 0);
      if (count >= 15) list = { count };
    }
    return {
      id: facts.id,
      owner: facts.owner,
      repo: facts.repo,
      ref: facts.ref,
      info: facts.info,
      readme: facts.readme,
      readmeName: facts.readmeName,
      latestRelease: facts.releases.find((r) => !r.prerelease) || facts.releases[0] || null,
      installed: this.library.get(facts.id),
      candidates: candidates.map((c, index) => ({
        index,
        strategy: c.strategy, title: c.title, detail: c.detail, confidence: Math.round(c.confidence * 100) / 100,
        kind: c.kind, needs: c.needs, available: c.available, reason: c.reason, version: c.version,
        download: c.download, shared: Boolean(c.shared),
        plan: c.recipe.steps.map(describeStep),
        then: describeLaunch(c.recipe.launch),
        trust: trustReport(facts, c, { sandbox }),
      })),
      trust: trustReport(facts, candidates[0], { sandbox }),
      list,
      rate: this.gh.rate,
    };
  }

  #sharedRecipe(id) {
    const file = path.join(this.paths.recipes, id.replace('/', '__') + '.json');
    try {
      const r = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (validateRecipe(r).length) return null;
      return { strategy: r.strategy, title: r.title || 'Shared recipe', detail: `from ${path.basename(file)}`, kind: r.launch.kind, needs: [], version: r.version, recipe: r, checksum: r.steps.some((s) => s.sha256) };
    } catch { return null; }
  }

  // --- install ----------------------------------------------------------------

  async install(input, candidateIndex = 0) {
    const ref = parseRepoRef(input);
    const facts = await this.facts(ref.owner, ref.repo);
    if (this.jobs.has(facts.id)) throw new Error('Already installing this app');
    const candidates = await planCandidates(facts, { gh: this.gh, tools: this.tools, override: this.#sharedRecipe(facts.id) });
    const candidate = candidates[candidateIndex];
    if (!candidate) throw new Error('No way to install this repo was found');
    if (!candidate.available) throw new Error(candidate.reason);
    return this.#runInstall(facts, candidate, {
      name: displayName(facts, candidate),
      description: facts.info.description, avatar: facts.info.avatar, htmlUrl: facts.info.htmlUrl, stars: facts.info.stars,
    });
  }

  // One install, any source. Emits job events; a failure puts back what was there.
  async #runInstall(facts, candidate, entry, { emitError = true } = {}) {
    if (this.jobs.has(facts.id)) throw new Error('Already installing this app');
    const unlock = this.#lock(facts.id);
    await this.runner.stopApp(facts.id);
    const controller = new AbortController();
    const job = { id: facts.id, strategy: candidate.strategy, startedAt: Date.now(), controller };
    this.jobs.set(facts.id, job);
    const emit = (e) => this.emit('event', { channel: 'job', appId: facts.id, ...e });
    emit({ type: 'begin', strategy: candidate.strategy, title: candidate.title });
    try {
      const res = await this.installer.install({ facts, candidate, onEvent: emit, signal: controller.signal });
      const old = this.library.get(facts.id);
      const app = this.library.put({
        ...entry,
        id: facts.id,
        owner: facts.owner,
        repo: facts.repo,
        name: res.displayName && !entry.curated ? res.displayName : entry.name,
        strategy: candidate.strategy,
        strategyTitle: candidate.title,
        kind: res.launch.kind,
        version: candidate.version,
        launch: res.launch,
        verified: res.verified,
        sizeBytes: res.sizeBytes,
        icon: res.icon || entry.icon || null,
        installedAt: old?.installedAt || Date.now(),
        updatedAt: old ? Date.now() : null,
        lastUsedAt: old?.lastUsedAt || null,
        rating: old?.rating || null,
      });
      emit({ type: 'done', app });
      return app;
    } catch (err) {
      err.code = errorCode(err);
      if (emitError) emit({ type: 'error', message: err.message, code: err.code, log: err.log || '' });
      throw err;
    } finally {
      this.jobs.delete(facts.id);
      unlock();
    }
  }

  // The store window, the CLI and an agent's MCP server may run at once: one
  // install per app across all of them. A lock left by a dead process is taken over.
  #lock(id) {
    const file = path.join(this.paths.apps, appDirName(id) + '.lock');
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const pid = Number(fs.readFileSync(file, 'utf8')) || 0;
      let alive = false;
      try { alive = pid > 0 && pid !== process.pid && process.kill(pid, 0); } catch { alive = false; }
      if (alive) throw new Error('Already installing this app in another window');
      fs.writeFileSync(file, String(process.pid));
    }
    return () => fs.rmSync(file, { force: true });
  }

  // --- curated catalog (simple mode) ------------------------------------------

  #curatedView(a, cat) {
    const st = platformStatus(cat, a, this.os);
    const installed = this.library.get(a.id);
    return {
      id: a.id, name: a.name, name_zh: a.name_zh, summary: a.summary, summary_zh: a.summary_zh,
      tasks: a.tasks || [], kind: a.kind, card: a.card || null, icon: a.icon, usage: a.usage, score: a.score,
      shown: shownHere(cat, a, this.os), available: st.available, verified: st.verified, checked: st.checked,
      installed: Boolean(installed), update: Boolean(installed && st.version && installed.version !== st.version && installed.curated),
    };
  }

  curated() {
    const cat = this.curatedStore.current;
    if (!cat) return { ok: false, error: this.curatedStore.error, tasks: this.curatedStore.tasks, apps: [] };
    return {
      ok: true, source: this.curatedStore.source, generatedAt: cat.generatedAt, os: this.os,
      verifiedHere: cat.verification?.[this.os] || null,
      tasks: this.curatedStore.tasks,
      apps: cat.apps.map((a) => this.#curatedView(a, cat)),
    };
  }

  curatedApp(id) {
    const cat = this.curatedStore.current;
    const a = this.curatedStore.get(id);
    if (!cat || !a) throw new Error('This app is not in the catalog');
    const p = a.platforms?.[this.os];
    return {
      ...a,
      ...this.#curatedView(a, cat),
      platforms: Object.fromEntries(Object.entries(a.platforms || {}).map(([os, v]) => [os, { source: v.source, version: v.recipe?.version, verified: v.verified?.ok ?? null }])),
      plan: p?.recipe ? p.recipe.steps.map(describeStep) : [],
      size: p?.recipe ? p.recipe.steps.reduce((n, s) => n + (s.size || 0), 0) || null : null,
    };
  }

  // Pinned recipe first; if it fails and the project is on GitHub, try the
  // routes the store can infer, so the user sees one "Install" that works.
  async installCurated(id) {
    const a = this.curatedStore.get(id);
    if (!a) throw new Error('This app is not in the catalog');
    const [owner, repo] = a.id.split('/');
    const facts = { id: a.id, owner, repo, info: { description: a.summary, htmlUrl: a.homepage, avatar: a.icon } };
    const entry = {
      curated: true, name: a.name, name_zh: a.name_zh, description: a.summary, summary_zh: a.summary_zh,
      avatar: a.icon, icon: null, htmlUrl: a.homepage || (a.github ? `https://github.com/${a.github}` : null), github: a.github || null,
    };
    const p = a.platforms?.[this.os];
    let firstErr = null;
    if (p?.recipe) {
      const candidate = { recipe: p.recipe, pinned: true, strategy: p.recipe.strategy, title: 'Verified recipe', version: p.recipe.version };
      try { return await this.#runInstall(facts, candidate, entry, { emitError: !a.github }); } catch (err) { firstErr = err; }
    }
    if (a.github && firstErr?.code !== 'cancelled') {
      try {
        const d = await this.details(a.github);
        for (const c of d.candidates.filter((x) => x.available).slice(0, 2)) {
          this.emit('event', { channel: 'job', appId: a.id, type: 'retry', title: c.title });
          try {
            await this.install(a.github, c.index);
            return this.library.update(a.id, { curated: true, name: a.name, name_zh: a.name_zh, summary_zh: a.summary_zh, avatar: a.icon });
          } catch (err) { firstErr ||= err; }
        }
      } catch (err) { firstErr ||= err; }
    }
    const err = firstErr || new Error('There is no version of this app for this computer yet');
    err.code ||= errorCode(err);
    this.emit('event', { channel: 'job', appId: a.id, type: 'error', message: err.message, code: err.code, log: err.log || '' });
    throw err;
  }

  // One after another: an onboarding pick, or a school/company app list.
  async installMany(ids) {
    const results = [];
    for (const id of ids) {
      try {
        const app = this.curatedStore.get(id) ? await this.installCurated(id) : await this.install(id);
        results.push({ id, ok: true, name: app.name });
      } catch (err) {
        results.push({ id, ok: false, code: err.code || errorCode(err), error: err.message });
      }
    }
    return results;
  }

  assistant(query) {
    const cat = this.curatedStore.current;
    if (!cat) return { tasks: [], apps: [] };
    const shown = cat.apps.filter((a) => shownHere(cat, a, this.os));
    return matchQuery(query, this.curatedStore.tasks, shown);
  }

  async refreshCatalog() {
    const url = this.settings.get().catalogUrl;
    if (!url) return { ok: false, reason: 'no catalog address set' };
    await this.curatedStore.refresh(url);
    return { ok: true, generatedAt: this.curatedStore.current?.generatedAt, source: this.curatedStore.source };
  }

  // Every installed app at its newest version; each one rolls back on failure.
  async updateAll() {
    const out = [];
    for (const app of this.library.all()) {
      try {
        const c = this.curatedStore.get(app.id);
        const pinned = c?.platforms?.[this.os]?.recipe;
        if (app.curated && pinned) {
          if (pinned.version === app.version) { out.push({ id: app.id, status: 'current' }); continue; }
          await this.installCurated(app.id);
          out.push({ id: app.id, status: 'updated', version: pinned.version });
          continue;
        }
        const u = await this.checkUpdate(app.id);
        if (!u?.update) { out.push({ id: app.id, status: 'current' }); continue; }
        const d = await this.details(`${app.owner}/${app.repo}`);
        const idx = d.candidates.find((x) => x.strategy === app.strategy && x.available)?.index ?? 0;
        await this.install(`${app.owner}/${app.repo}`, idx);
        out.push({ id: app.id, status: 'updated', version: u.latest });
      } catch (err) {
        out.push({ id: app.id, status: 'failed', code: err.code || errorCode(err), error: err.message });
      }
    }
    return out;
  }

  rate(id, value) {
    if (!['good', 'bad', 'later'].includes(value)) throw new Error('Unknown rating');
    return this.library.update(id, value === 'later' ? { rateAfter: Date.now() + 7 * 86_400_000 } : { rating: value, ratedAt: Date.now() });
  }

  // A problem report with nothing personal in it: no home path, no tokens.
  async report(id) {
    const app = this.library.get(id) || { id };
    const log = await this.logs(id).catch(() => '');
    const plat = currentPlatform();
    const text = [
      `Awesome App Store problem report`,
      `app: ${id}${app.version ? ' ' + app.version : ''}`,
      `route: ${app.strategy || '-'}`,
      `computer: ${platformLabel(plat)} (${plat.os}/${plat.arch}${plat.libc ? '/' + plat.libc : ''})`,
      `catalog: ${this.curatedStore.current?.generatedAt || '-'} (${this.curatedStore.source || 'none'})`,
      '',
      log.slice(-12_000),
    ].join('\n');
    return scrub(text);
  }

  exportList() {
    return { schema: 1, kind: 'awesome-app-store-list', exportedAt: new Date().toISOString(), apps: this.library.all().map((a) => a.id) };
  }

  async installList(list) {
    const ids = Array.isArray(list) ? list : list?.apps;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string' && /^[\w.-]+\/[\w.-]+$/.test(x))) throw new Error('This is not an app list');
    return this.installMany(ids.slice(0, 200));
  }

  cancel(id) {
    this.jobs.get(id.toLowerCase())?.controller.abort();
  }

  async uninstall(id) {
    const app = this.library.get(id);
    if (!app) return false;
    await this.runner.stopApp(app.id);
    const ap = this.paths.app(app.id);
    if (app.launch?.container && (this.tools.podman || this.tools.docker)) {
      await run([this.tools.podman || this.tools.docker, 'rmi', '-f', app.launch.container.image], { timeoutMs: 60_000 }).catch(() => {});
    }
    await fsp.rm(ap.dir, { recursive: true, force: true });
    await fsp.rm(ap.dir + '.prev', { recursive: true, force: true });
    this.library.remove(app.id);
    return true;
  }

  installedApps() {
    return this.library.all().map((a) => ({
      ...a,
      name: a.name === a.repo && GENERIC_REPO.test(a.name) ? a.owner : a.name,   // installs from before displayName()
      running: this.runner.list().filter((r) => r.appId === a.id && r.status !== 'exited'),
    }));
  }

  async checkUpdate(id) {
    const app = this.library.get(id);
    if (!app) return null;
    const facts = await this.facts(app.owner, app.repo, { fresh: true });
    const cands = await planCandidates(facts, { gh: this.gh, tools: this.tools, override: this.#sharedRecipe(app.id) });
    const same = cands.find((c) => c.strategy === app.strategy) || cands[0];
    return { current: app.version, latest: same?.version || null, update: Boolean(same && same.version && same.version !== app.version) };
  }

  async exportRecipe(id) {
    const ap = this.paths.app(id);
    return JSON.parse(await fsp.readFile(ap.recipe, 'utf8'));
  }

  async importRecipe(recipe) {
    const errors = validateRecipe(recipe);
    if (errors.length) throw new Error(errors.join('; '));
    const file = path.join(this.paths.recipes, recipe.repo.replace('/', '__') + '.json');
    await fsp.writeFile(file, JSON.stringify(recipe, null, 2));
    return { saved: file };
  }

  // --- launch -----------------------------------------------------------------

  async launch(id) {
    const app = this.library.get(id);
    if (!app) throw new Error('Not installed');
    this.library.update(app.id, { lastUsedAt: Date.now() });
    if (app.launch.kind === 'cli') return { kind: 'cli', appId: app.id };
    return this.runner.start(app);
  }

  stop(runId) { return this.runner.stop(runId); }
  runs() { return this.runner.list(); }
  runInfo(runId) { const r = this.runner.get(runId); return r ? { ...this.runner.list().find((x) => x.runId === runId) } : null; }
  input(runId, text) { return this.runner.writeInput(runId, text); }

  async cliHelp(id, subcommand = [], command = null) {
    const app = this.library.get(id);
    if (!app) throw new Error('Not installed');
    const ap = this.paths.app(app.id);
    const cmd = command || app.launch.command[0];
    const exe = path.join(ap.dir, cmd);
    let text = '';
    for (const flag of ['--help', '-h', 'help']) {
      try {
        const res = await run([exe, ...subcommand, flag], { cwd: ap.home, env: { HOME: ap.home, NO_COLOR: '1', COLUMNS: '120', PAGER: 'cat' }, timeoutMs: 15_000 });
        text = res.out;
      } catch (err) {
        text = err.out || '';        // many tools print help and exit 1/2
      }
      if (/-{1,2}\w/.test(text) || /usage/i.test(text)) break;
    }
    const schema = parseHelp(text, { command: path.basename(exe) });
    schema.options = schema.options.filter((o) => !isMetaOption(o));
    return {
      appId: app.id, name: app.name, command: cmd, commands: app.launch.commands || [cmd], subcommand, helpText: text.slice(0, 60_000), schema,
      sandbox: sandboxAvailable(this.tools) && this.settings.get().sandbox !== false && app.sandbox !== false,
    };
  }

  // form → argv → run. raw: an argv typed by the user instead of the form.
  cliRun(id, { schema, values, raw, subcommand = [], command = null }) {
    const app = this.library.get(id);
    if (!app) throw new Error('Not installed');
    const args = raw ? raw : [...subcommand, ...buildArgv(schema, values)];
    const pathValues = [];
    if (values) {
      for (const o of schema.options) if (['path', 'dir'].includes(o.type) && values.options?.[o.long || o.short]) pathValues.push(values.options[o.long || o.short]);
      schema.positionals.forEach((p, i) => { const v = values.positionals?.[i]; if (['path', 'dir'].includes(p.type) && v) pathValues.push(...[].concat(v)); });
    }
    if (raw) pathValues.push(...raw.filter((a) => path.isAbsolute(a)));
    const grants = grantsForArgs(pathValues);
    this.library.update(app.id, { lastUsedAt: Date.now() });
    return this.runner.runCli(app, { args, grants, command });
  }

  terminalCommand(id) {
    const app = this.library.get(id);
    if (!app) throw new Error('Not installed');
    const ap = this.paths.app(app.id);
    const bin = ap.bin;
    if (process.platform === 'win32') return { shell: `set PATH=${bin};%PATH%`, bin };
    return { shell: `export PATH="${bin}:$PATH"`, bin, command: path.basename(app.launch.command[0]) };
  }

  async logs(id) {
    const ap = this.paths.app(id);
    const parts = [];
    for (const f of [ap.log, path.join(ap.dir, 'run.log')]) {
      try { parts.push(`==> ${path.basename(f)}\n` + (await fsp.readFile(f, 'utf8')).slice(-40_000)); } catch { /* none */ }
    }
    return parts.join('\n\n');
  }

  getSettings() {
    const s = this.settings.get();
    return {
      ...s, githubToken: s.githubToken ? '••••' + s.githubToken.slice(-4) : '',
      hasToken: Boolean(this.#token()), tokenSource: this.#tokenSource(), ghAvailable: Boolean(this.tools.gh),
      cores: os.availableParallelism?.() || os.cpus().length,
    };
  }

  async setSettings(patch) {
    const allowed = {};
    if (typeof patch.githubToken === 'string' && !patch.githubToken.startsWith('••••')) allowed.githubToken = patch.githubToken.trim();
    if (Number.isInteger(patch.cpuCores) && patch.cpuCores >= 1) allowed.cpuCores = patch.cpuCores;
    if (typeof patch.sandbox === 'boolean') allowed.sandbox = patch.sandbox;
    if (typeof patch.useGhLogin === 'boolean') allowed.useGhLogin = patch.useGhLogin;
    if (['simple', 'advanced'].includes(patch.mode)) allowed.mode = patch.mode;
    if (['auto', 'zh', 'en'].includes(patch.lang)) allowed.lang = patch.lang;
    if (typeof patch.onboarded === 'boolean') allowed.onboarded = patch.onboarded;
    if (typeof patch.catalogUrl === 'string' && (patch.catalogUrl === '' || /^https:\/\/[^\s]+$/.test(patch.catalogUrl))) allowed.catalogUrl = patch.catalogUrl.trim();
    if (Array.isArray(patch.mirrors)) allowed.mirrors = patch.mirrors.map((m) => String(m).trim()).filter((m) => /^https?:\/\/[^\s]+$/.test(m)).slice(0, 5);
    if (Array.isArray(patch.awesomeLists)) allowed.awesomeLists = patch.awesomeLists.filter((x) => parseRepoRef(x)).slice(0, 30);
    this.settings.set(allowed);
    if ('githubToken' in allowed) this.gh.token = this.#token();
    if ('useGhLogin' in allowed) {
      this.factsCache.clear();
      this.ghReady = this.#loadGhLogin();
      if (allowed.useGhLogin && !(await this.ghReady)) {
        this.settings.set({ useGhLogin: false });
        throw new Error('The GitHub CLI is not signed in. Run "gh auth login" in a terminal, then try again.');
      }
    }
    return this.getSettings();
  }

  setAppOptions(id, { sandbox }) {
    return this.library.update(id, typeof sandbox === 'boolean' ? { sandbox } : {});
  }

  // --- AI agents (Settings → AI agents) -----------------------------------------

  agentStatus() { return this.agent.status(); }
  setAgentSettings(patch) { return this.agent.setSettings(patch); }
  answerAgentRequest(id, allow) { return this.agent.answer(id, allow); }

  async shutdown() {
    await this.runner.stopAll();
  }
}

const GENERIC_REPO = /^(cli|app|apps|core|desktop|server|client|main|src|tool|tools|web|ui|gui)$/i;

// "httpie/cli" should show as "httpie", not "cli".
function displayName(facts, candidate) {
  if (!GENERIC_REPO.test(facts.repo)) return facts.repo;
  const pkg = candidate.recipe.steps.find((s) => s.spec)?.spec?.split(/[=@]/)[0];
  return pkg && !GENERIC_REPO.test(pkg) ? pkg : facts.owner;
}

// Plain-language error classes; the UI words them for people.
export function errorCode(err) {
  const m = `${err?.code || ''} ${err?.message || ''} ${err?.cause?.code || ''}`;
  if (/Cancelled|AbortError/i.test(m)) return 'cancelled';
  if (/ENOSPC|no space/i.test(m)) return 'disk';
  if (/Checksum mismatch/i.test(m)) return 'checksum';
  if (/rate limit/i.test(m)) return 'busy';
  if (/EACCES|EPERM|permission denied/i.test(m)) return 'permission';
  if (/no program for this computer|no version of this app|No way to install|not available/i.test(m)) return 'unsupported';
  if (/ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|fetch failed|Cannot reach|Download failed|socket|network/i.test(m)) return 'network';
  return 'unknown';
}

function scrub(text) {
  const home = os.homedir();
  return text.split(home).join('~')
    .replace(/(gh[pousr]_|github_pat_)[A-Za-z0-9_]{10,}/g, '[token]')
    .replace(/(Bearer|token)\s+[A-Za-z0-9._-]{12,}/gi, '$1 [token]')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, '[email]');
}

// Methods the UI may call over IPC / HTTP. Anything else is refused.
export const PUBLIC_METHODS = [
  'status', 'home', 'search', 'awesomeList', 'details', 'install', 'cancel', 'uninstall', 'installedApps', 'checkUpdate',
  'exportRecipe', 'importRecipe', 'launch', 'stop', 'runs', 'runInfo', 'input', 'cliHelp', 'cliRun', 'terminalCommand', 'logs',
  'getSettings', 'setSettings', 'setAppOptions',
  'curated', 'curatedApp', 'installCurated', 'installMany', 'assistant', 'refreshCatalog', 'updateAll', 'rate', 'report',
  'exportList', 'installList', 'agentStatus', 'setAgentSettings', 'answerAgentRequest',
];
