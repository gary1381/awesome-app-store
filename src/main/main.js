// Electron main process: the store window, app windows for web apps, and the
// IPC bridge to the engine.
import { app, BrowserWindow, ipcMain, shell, dialog, Menu, nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Engine, PUBLIC_METHODS } from '../engine/index.js';
import { which } from '../engine/tools.js';
import { startUpdater, checkForUpdates, quitAndInstall, updateStatus } from './updater.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const ICON = path.join(ROOT, 'build', 'icon.png');

// `<app> --aas-mcp`: only the MCP server for AI agents (stdin/stdout), no
// window and no single-instance lock. An AppImage mounts at a new path on each
// start, so agents are given the AppImage itself (connectInfo in agent-hub.js).
const MCP_MODE = process.argv.includes('--aas-mcp');

if (MCP_MODE) {
  app.dock?.hide();
  import('../mcp/server.js').then((m) => m.serve()).then(() => app.exit(0), (err) => { console.error(err); app.exit(1); });
} else if (!app.requestSingleInstanceLock()) app.quit();

let engine;
let mainWindow;
const appWindows = new Map();     // runId → BrowserWindow

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    title: 'Awesome App Store',
    icon: ICON,
    backgroundColor: '#f6f7f9',
    show: !process.env.AAS_SHOT,
    webPreferences: {
      offscreen: Boolean(process.env.AAS_SHOT),     // hidden windows stop painting; offscreen ones keep going
      preload: path.join(HERE, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  mainWindow.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.on('closed', () => { mainWindow = null; });
  if (process.env.AAS_SHOT) mainWindow.webContents.once('did-finish-load', () => runShots(mainWindow));
}

// A web app gets its own window and its own storage partition, so its cookies
// and local data persist and stay apart from every other app.
function openAppWindow({ url, title, appId, runId }) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error('App windows only open local addresses');
  const existing = appWindows.get(runId);
  if (existing && !existing.isDestroyed()) { existing.focus(); return true; }
  const win = new BrowserWindow({
    width: 1240,
    height: 860,
    title: title || 'App',
    icon: ICON,
    autoHideMenuBar: true,
    show: !process.env.AAS_SHOT,
    webPreferences: {
      offscreen: Boolean(process.env.AAS_SHOT),
      partition: 'persist:app-' + String(appId).replace(/[^a-z0-9]+/gi, '-'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  const origin = new URL(url).origin;
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (u.startsWith(origin)) return { action: 'allow' };
    if (/^https?:\/\//.test(u)) shell.openExternal(u);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, u) => {
    if (!u.startsWith(origin)) { e.preventDefault(); if (/^https?:\/\//.test(u)) shell.openExternal(u); }
  });
  win.on('page-title-updated', (e, t) => { e.preventDefault(); win.setTitle(`${title} — ${t}`); });
  win.on('closed', () => {
    appWindows.delete(runId);
    if (runId && !process.env.AAS_KEEP_SERVERS) engine.stop(runId).catch(() => {});
  });
  win.loadURL(url);
  appWindows.set(runId, win);
  return true;
}

function openTerminal({ bin, cwd }) {
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH };
  const where = cwd || app.getPath('home');
  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', 'cmd.exe', '/K', `set "PATH=${bin};%PATH%"`], { cwd: where, env, detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  if (process.platform === 'darwin') {
    const script = `tell application "Terminal" to do script "export PATH='${bin}':$PATH; cd ~"`;
    spawn('osascript', ['-e', script, '-e', 'tell application "Terminal" to activate'], { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  for (const [cmd, args] of [
    ['x-terminal-emulator', []], ['gnome-terminal', ['--']], ['konsole', ['-e']], ['xfce4-terminal', ['-x']], ['kitty', []], ['alacritty', ['-e']], ['xterm', ['-e']],
  ]) {
    const exe = which(cmd);
    if (!exe) continue;
    const shellPath = process.env.SHELL || '/bin/bash';
    spawn(exe, args.length ? [...args, shellPath] : [], { cwd: where, env, detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  throw new Error('No terminal program found');
}

const NATIVE = {
  openAppWindow: (opts) => openAppWindow(opts),
  openExternal: (url) => { if (!/^https?:\/\//.test(url)) throw new Error('Only web links'); return shell.openExternal(url); },
  async pickPath({ dir = false, save = false } = {}) {
    if (save) {
      const r = await dialog.showSaveDialog(mainWindow, {});
      return r.canceled ? null : r.filePath;
    }
    const r = await dialog.showOpenDialog(mainWindow, { properties: [dir ? 'openDirectory' : 'openFile'] });
    return r.canceled ? null : r.filePaths[0];
  },
  showFolder: (p) => shell.openPath(p),
  openTerminal: (opts) => openTerminal(opts),
  iconData(appId) {
    const a = engine.library.get(appId);
    if (!a?.icon) return null;
    const file = path.join(engine.paths.app(a.id).dir, a.icon);
    if (!fs.existsSync(file)) return null;
    const ext = path.extname(file) === '.svg' ? 'svg+xml' : 'png';
    return `data:image/${ext};base64,${fs.readFileSync(file).toString('base64')}`;
  },
  // Self-update (src/main/updater.js); harmless no-ops when updates are off.
  checkForUpdates: () => checkForUpdates(),
  updateStatus: () => updateStatus(),
  quitAndInstall: () => quitAndInstall(),
};

function sendToStore(e) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('aas:event', e);
}

function wireIpc() {
  ipcMain.handle('aas:invoke', async (_e, method, args) => {
    if (!PUBLIC_METHODS.includes(method)) throw new Error(`Unknown method ${method}`);
    return engine[method](...(args || []));
  });
  ipcMain.handle('aas:native', async (_e, method, args) => {
    if (!Object.hasOwn(NATIVE, method)) throw new Error(`Unknown native method ${method}`);
    return NATIVE[method](...(args || []));
  });
  engine.on('event', sendToStore);
}

function buildMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Screenshot mode for tests: AAS_SHOT=<dir>, AAS_SHOT_SCRIPT=<json of steps>.
async function runShots(win) {
  const dir = process.env.AAS_SHOT;
  fs.mkdirSync(dir, { recursive: true });
  const steps = process.env.AAS_SHOT_SCRIPT ? JSON.parse(fs.readFileSync(process.env.AAS_SHOT_SCRIPT, 'utf8')) : [{ wait: 2500, shot: 'home' }];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const s of steps) {
    try {
      if (s.js) await win.webContents.executeJavaScript(s.js);
      if (s.wait) await wait(s.wait);
      if (s.shot) {
        const target = s.window === 'app' ? [...appWindows.values()].at(-1) : win;
        if (!target) { console.log(`shot ${s.shot}: no window`); continue; }
        const img = await target.webContents.capturePage();
        fs.writeFileSync(path.join(dir, s.shot + '.png'), img.toPNG());
        console.log(`shot ${s.shot}`);
      }
      if (s.eval) console.log(`eval: ${JSON.stringify(await win.webContents.executeJavaScript(s.eval))}`);
    } catch (err) {
      console.log(`step failed: ${err.message}`);
    }
  }
  app.quit();
}

app.whenReady().then(() => {
  if (MCP_MODE) return;
  if (process.platform === 'darwin' && fs.existsSync(ICON)) app.dock?.setIcon(nativeImage.createFromPath(ICON));
  engine = new Engine();
  engine.agent.watch();
  wireIpc();
  buildMenu();
  createMainWindow();
  app.on('activate', () => { if (!mainWindow) createMainWindow(); });
  // Packaged builds only, never in screenshot mode; offline or no release is fine.
  if (app.isPackaged && !process.env.AAS_SHOT) {
    startUpdater({
      send: sendToStore,
      // Before restarting into a new version, stop running apps cleanly, then let quit go straight through.
      beforeInstall: async () => { await engine.shutdown().catch(() => {}); quitting = true; },
    }).catch((err) => console.log(`[updater] not started: ${err.message}`));
  }
});

app.on('second-instance', () => {
  if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
});

let quitting = false;
app.on('before-quit', async (e) => {
  if (quitting || !engine) return;
  e.preventDefault();
  quitting = true;
  await engine.shutdown().catch(() => {});
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
