// Where the store keeps its data. AAS_HOME overrides the per-OS default.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export function dataHome() {
  if (process.env.AAS_HOME) return path.resolve(process.env.AAS_HOME);
  const home = os.homedir();
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'AwesomeAppStore');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Awesome App Store');
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'awesome-app-store');
}

export function appId(owner, repo) {
  return `${owner}/${repo}`.toLowerCase();
}

export function appDirName(id) {
  return id.replace('/', '__').replace(/[^a-z0-9._-]/gi, '_');
}

export class Paths {
  constructor(root = dataHome()) {
    this.root = root;
    this.cache = path.join(root, 'cache');
    this.runtimes = path.join(root, 'runtimes');
    this.apps = path.join(root, 'apps');
    this.library = path.join(root, 'library.json');
    this.settings = path.join(root, 'settings.json');
    this.recipes = path.join(root, 'recipes');
  }

  app(id) {
    const dir = path.join(this.apps, appDirName(id));
    return {
      dir,
      dl: path.join(dir, 'dl'),
      pkg: path.join(dir, 'pkg'),
      bin: path.join(dir, 'bin'),
      env: path.join(dir, 'env'),
      data: path.join(dir, 'data'),
      home: path.join(dir, 'home'),
      src: path.join(dir, 'src'),
      recipe: path.join(dir, 'recipe.json'),
      log: path.join(dir, 'log.txt'),
    };
  }

  ensure() {
    for (const d of [this.root, this.cache, this.runtimes, this.apps, this.recipes]) {
      fs.mkdirSync(d, { recursive: true });
    }
    return this;
  }
}
