// Installed apps and settings, each kept in one JSON file.
import fs from 'node:fs';

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export class Library {
  constructor(file) {
    this.file = file;
    this.data = readJson(file, { apps: {} });
  }

  all() {
    return Object.values(this.data.apps).sort((a, b) => (b.lastUsedAt || b.installedAt) - (a.lastUsedAt || a.installedAt));
  }

  get(id) {
    return this.data.apps[id.toLowerCase()] || null;
  }

  put(app) {
    this.data.apps[app.id] = app;
    writeJson(this.file, this.data);
    return app;
  }

  update(id, patch) {
    const app = this.get(id);
    if (!app) return null;
    return this.put({ ...app, ...patch });
  }

  remove(id) {
    delete this.data.apps[id.toLowerCase()];
    writeJson(this.file, this.data);
  }
}

export const DEFAULT_SETTINGS = {
  githubToken: '',
  useGhLogin: false,      // borrow the GitHub CLI's login (read at start, kept in memory only)
  cpuCores: 2,
  sandbox: true,
  awesomeLists: [],      // lists the user added; the catalog brings its own
};

export class Settings {
  constructor(file) {
    this.file = file;
    this.data = { ...DEFAULT_SETTINGS, ...readJson(file, {}) };
  }

  get() {
    return this.data;
  }

  set(patch) {
    this.data = { ...this.data, ...patch };
    writeJson(this.file, this.data);
    return this.data;
  }
}
