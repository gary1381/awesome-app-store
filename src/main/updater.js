// Self-update for the packaged store (electron-updater, GitHub Releases feed).
//
// Runs only in a packaged build that can replace itself: Windows NSIS install,
// macOS app from the zip/dmg, Linux AppImage. The Linux .deb, `npm start`
// and screenshot mode (AAS_SHOT) never check. Being offline, GitHub being
// unreachable, or the repo having no published release yet is normal: it is
// logged and the store carries on without telling the user.
//
// The UI hears about updates on the existing 'aas:event' channel:
//   { channel: 'update', type: 'available',  version }            found, downloading in the background
//   { channel: 'update', type: 'downloaded', version }            ready; installs on quit, or now via quitAndInstall
//   { channel: 'update', type: 'error', version, message }        a real failure (bad download, bad signature …)
// See docs/RELEASE.md.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const FIRST_CHECK_AFTER_MS = 20 * 1000;          // let the window and engine settle first
const LOG_MAX_BYTES = 512 * 1024;

// Errors that only mean "no update right now". Logged, never shown.
// (The last text pattern is Squirrel.Mac on an unsigned/ad-hoc build: it can never update, so don't nag.)
const QUIET_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ENETUNREACH',
  'EHOSTUNREACH', 'ENETDOWN', 'EPIPE', 'ECONNABORTED',
  'ERR_UPDATER_LATEST_VERSION_NOT_FOUND', 'ERR_UPDATER_NO_PUBLISHED_VERSIONS', 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND',
  'ERR_UPDATER_RELEASE_NOT_FOUND', 'ERR_UPDATER_INVALID_RELEASE_FEED',
]);
const QUIET_TEXT = /net::ERR_|getaddrinfo|socket hang up|timed? ?out|network|offline|ENOTFOUND|ECONNRESET|ETIMEDOUT|HttpError: (404|403|429|5\d\d)|HTTP error: (Not Found|Forbidden|Too Many Requests|Bad Gateway|Service Unavailable|Gateway Timeout)|rate limit|Unable to find latest version|No published versions|Cannot find .*\.yml|Cannot parse releases feed|Could not get code signature for running application/i;

let updater = null;                 // electron-updater's AppUpdater once enabled
let disabledReason = 'not started';
let send = () => {};
let beforeInstall = async () => {};
let timer = null;
const state = { available: null, downloaded: null, lastCheck: null, lastError: null };
const shownErrors = new Set();      // tell the UI about each distinct failure once per session
const announced = new Set();        // 'available:0.2.0', 'downloaded:0.2.0': each once, not again every 6 hours

// ---------- log ----------
let logFile = null;
function writeLog(level, parts) {
  const text = parts.map((p) => (p instanceof Error ? (p.stack || p.message) : typeof p === 'string' ? p : JSON.stringify(p))).join(' ');
  const line = `${new Date().toISOString()} ${level} ${text}\n`;
  try {
    if (!logFile) {
      const dir = app.getPath('logs');
      fs.mkdirSync(dir, { recursive: true });
      logFile = path.join(dir, 'updater.log');
    }
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > LOG_MAX_BYTES) fs.renameSync(logFile, logFile + '.old');
    fs.appendFileSync(logFile, line);
  } catch { /* logging must never break the app */ }
  if (level !== 'debug') console.log(`[updater] ${level} ${text}`);
}
const log = {
  info: (...a) => writeLog('info', a),
  warn: (...a) => writeLog('warn', a),
  error: (...a) => writeLog('error', a),
  debug: (...a) => writeLog('debug', a),
};

export function isQuietError(err) {
  if (!err) return true;
  if (QUIET_CODES.has(err.code)) return true;
  const status = Number(err.statusCode);
  if (status === 403 || status === 404 || status === 429 || (status >= 500 && status <= 599)) return true;   // no release yet / rate limit / GitHub down
  return QUIET_TEXT.test(String(err.message || err));
}

function plainMessage(err) {
  return String(err?.message || err || 'Unknown error').split('\n')[0].slice(0, 300);
}

function whyDisabled() {
  if (!app.isPackaged) return 'not a packaged build';
  if (process.env.AAS_SHOT) return 'screenshot mode';
  if (process.env.AAS_NO_UPDATE) return 'AAS_NO_UPDATE is set';
  if (process.platform === 'linux') {
    if (!process.env.APPIMAGE) return 'Linux packages other than the AppImage update through the system package manager';
  } else if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return `no self-update on ${process.platform}`;
  }
  return null;
}

function notify(type, extra = {}) {
  if (type !== 'error') {
    const key = `${type}:${extra.version}`;
    if (announced.has(key)) return;
    announced.add(key);
  }
  try { send({ channel: 'update', type, ...extra }); } catch (err) { log.warn('could not tell the window:', err); }
}

// ---------- start ----------
// opts.send(event): deliver an event to the store window.
// opts.beforeInstall(): async clean-up before quitAndInstall (stop running apps).
export async function startUpdater(opts = {}) {
  if (updater) return true;
  if (typeof opts.send === 'function') send = opts.send;
  if (typeof opts.beforeInstall === 'function') beforeInstall = opts.beforeInstall;
  const reason = whyDisabled();
  if (reason) { disabledReason = reason; log.info(`self-update off: ${reason}`); return false; }

  try {
    const mod = await import('electron-updater');
    const autoUpdater = mod.autoUpdater ?? mod.default?.autoUpdater;
    if (!autoUpdater) throw new Error('electron-updater did not load');
    autoUpdater.logger = log;
    autoUpdater.autoDownload = true;              // download in the background
    autoUpdater.autoInstallOnAppQuit = true;      // install when the user quits
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    // Testing or a mirror: AAS_UPDATE_URL=https://host/path/ serving latest*.yml + installers.
    if (process.env.AAS_UPDATE_URL) autoUpdater.setFeedURL({ provider: 'generic', url: process.env.AAS_UPDATE_URL });

    autoUpdater.on('update-available', (info) => {
      state.available = info?.version || null;
      log.info(`update ${state.available} available, downloading`);
      notify('available', { version: state.available });
    });
    autoUpdater.on('update-not-available', (info) => log.info(`up to date (${app.getVersion()}; feed has ${info?.version || '?'})`));
    autoUpdater.on('update-downloaded', (info) => {
      state.downloaded = info?.version || state.available;
      log.info(`update ${state.downloaded} downloaded; installs on quit`);
      notify('downloaded', { version: state.downloaded });
    });
    // Must always have a listener: an EventEmitter 'error' without one throws.
    autoUpdater.on('error', (err) => {
      const message = plainMessage(err);
      state.lastError = message;
      if (isQuietError(err)) { log.info(`no update this time: ${message}`); return; }
      log.error('update failed:', err);
      if (shownErrors.has(message)) return;
      shownErrors.add(message);
      notify('error', { version: state.available || undefined, message });
    });

    updater = autoUpdater;
    disabledReason = null;
  } catch (err) {
    disabledReason = `updater failed to start: ${plainMessage(err)}`;
    log.error(disabledReason, err);
    return false;
  }

  setTimeout(() => { check().catch(() => {}); }, FIRST_CHECK_AFTER_MS).unref?.();
  timer = setInterval(() => { check().catch(() => {}); }, CHECK_EVERY_MS);
  timer.unref?.();
  return true;
}

export function stopUpdater() {
  if (timer) clearInterval(timer);
  timer = null;
}

function offReason() {
  return disabledReason === 'not started' ? (whyDisabled() || disabledReason) : disabledReason;
}

async function check() {
  if (!updater) return { ok: false, enabled: false, reason: offReason(), current: app.getVersion() };
  state.lastCheck = new Date().toISOString();
  try {
    const result = await updater.checkForUpdates();
    state.lastError = null;
    // Download failures arrive through the 'error' event; don't leave the promise unhandled.
    result?.downloadPromise?.catch?.(() => {});
    const version = result?.updateInfo?.version || null;
    const available = Boolean(result?.isUpdateAvailable);
    return { ok: true, enabled: true, current: app.getVersion(), available, version: available ? version : null, downloaded: state.downloaded };
  } catch (err) {
    // The 'error' listener already logged it (and told the UI if it matters).
    return { ok: false, enabled: true, current: app.getVersion(), error: plainMessage(err), quiet: isQuietError(err), downloaded: state.downloaded };
  }
}

// ---------- methods the store page can call (NATIVE in main.js) ----------
export function checkForUpdates() {
  return check();
}

export function updateStatus() {
  return { enabled: Boolean(updater), reason: updater ? null : offReason(), current: app.getVersion(), ...state };
}

// Restart now into the downloaded version. Returns false when nothing is ready.
export async function quitAndInstall() {
  if (!updater || !state.downloaded) return false;
  log.info(`installing ${state.downloaded} now`);
  try { await beforeInstall(); } catch (err) { log.warn('clean-up before install failed:', err); }
  // isSilent: no installer windows on Windows; isForceRunAfter: reopen the store afterwards.
  setImmediate(() => {
    try { updater.quitAndInstall(true, true); } catch (err) { log.error('quitAndInstall failed:', err); notify('error', { version: state.downloaded, message: plainMessage(err) }); }
  });
  return true;
}
