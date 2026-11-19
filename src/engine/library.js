// Installed apps and settings, each kept in one JSON file.
import fs from 'node:fs';

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// Writes replace the file (new inode), so inode + mtime + size tells a newer
// file apart even when two writes land in the same clock tick.
function stamp(file) {
  try { const st = fs.statSync(file); return `${st.ino}:${st.mtimeMs}:${st.size}`; } catch { return ''; }
}

function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

// The store window, the CLI and an agent's MCP server can all run at once on
// one library file, so each read picks up a newer file and each write is a
// read-modify-write of one entry.
export class Library {
  constructor(file) {
    this.file = file;
    this.stamp = null;
    this.data = { apps: {} };
    this.#reload();
  }

  #reload() {
    const now = stamp(this.file);
    if (now === this.stamp) return;
    this.stamp = now;
    this.data = readJson(this.file, { apps: {} });
    this.data.apps ||= {};
  }

  #write(change) {
    this.#reload();
    change(this.data.apps);
    writeJson(this.file, this.data);
    this.stamp = stamp(this.file);
  }

  all() {
    this.#reload();
    return Object.values(this.data.apps).sort((a, b) => (b.lastUsedAt || b.installedAt) - (a.lastUsedAt || a.installedAt));
  }

  get(id) {
    this.#reload();
    return this.data.apps[id.toLowerCase()] || null;
  }

  put(app) {
    this.#write((apps) => { apps[app.id] = app; });
    return app;
  }

  update(id, patch) {
    const app = this.get(id);
    if (!app) return null;
    return this.put({ ...app, ...patch });
  }

  remove(id) {
    this.#write((apps) => { delete apps[id.toLowerCase()]; });
  }
}

export const DEFAULT_SETTINGS = {
  githubToken: '',
  useGhLogin: false,      // borrow the GitHub CLI's login (read at start, kept in memory only)
  mode: 'simple',         // simple: curated apps only; advanced: everything on GitHub
  lang: 'auto',           // auto | zh | en
  onboarded: false,
  catalogUrl: '',         // where a newer signed curated catalog can be fetched
  mirrors: [],            // download mirrors, used only for files with a known sha256
  cpuCores: 2,
  sandbox: true,
  awesomeLists: [],      // lists the user added; the catalog brings its own
  agent: {},              // AI agents: see AGENT_DEFAULTS in agent.js
};

export class Settings {
  constructor(file) {
    this.file = file;
    this.data = { ...DEFAULT_SETTINGS, ...readJson(file, {}) };
    this.stamp = stamp(file);
  }

  get() {
    const now = stamp(this.file);
    if (now && now !== this.stamp) { this.stamp = now; this.data = { ...DEFAULT_SETTINGS, ...readJson(this.file, {}) }; }
    return this.data;
  }

  set(patch) {
    this.data = { ...this.get(), ...patch };
    writeJson(this.file, this.data);
    this.stamp = stamp(this.file);
    return this.data;
  }
}
