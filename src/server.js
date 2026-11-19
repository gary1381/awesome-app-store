#!/usr/bin/env node
// Web mode: the same store UI and engine, served on 127.0.0.1 for a browser.
// Every API call needs the token printed at start, and the Host header must be
// local, so other web pages cannot drive installs (CSRF / DNS rebinding).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Engine, PUBLIC_METHODS } from './engine/index.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.AAS_PORT || 4785);
const TOKEN = process.env.AAS_TOKEN || crypto.randomBytes(18).toString('base64url');
const STATIC = {
  '/src/renderer/': path.join(ROOT, 'src', 'renderer'),
  '/node_modules/marked/lib/': path.join(ROOT, 'node_modules', 'marked', 'lib'),
  '/node_modules/dompurify/dist/': path.join(ROOT, 'node_modules', 'dompurify', 'dist'),
  '/build/': path.join(ROOT, 'build'),
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

const engine = new Engine();
engine.agent.watch();
const clients = new Set();
engine.on('event', (e) => {
  const data = `data: ${JSON.stringify(e)}\n\n`;
  for (const res of clients) res.write(data);
});

function localHost(req) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host || '');
}

function authed(req, url) {
  const t = req.headers['x-aas-token'] || url.searchParams.get('t') || '';
  return t.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(TOKEN));
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

async function body(req) {
  const chunks = [];
  for await (const c of req) { chunks.push(c); if (chunks.length > 2000) throw new Error('too big'); }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!localHost(req)) { res.writeHead(403).end('Local access only'); return; }

  if (url.pathname === '/') {
    res.writeHead(302, { Location: `/src/renderer/index.html#t=${TOKEN}` }).end();
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    if (!authed(req, url)) { sendJson(res, 401, { ok: false, error: 'Missing or wrong token' }); return; }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': hi\n\n');
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
      req.on('close', () => { clients.delete(res); clearInterval(ping); });
      return;
    }
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'POST only' }); return; }
    try {
      const { method, args = [] } = await body(req);
      if (url.pathname === '/api/invoke') {
        if (!PUBLIC_METHODS.includes(method)) throw new Error(`Unknown method ${method}`);
        sendJson(res, 200, { ok: true, result: (await engine[method](...args)) ?? null });
      } else if (url.pathname === '/api/native') {
        // A browser has no native dialogs or windows; the page falls back to tabs and text fields.
        const result = method === 'terminal' ? engine.terminalCommand(args[0]) : null;
        sendJson(res, 200, { ok: true, result });
      } else sendJson(res, 404, { ok: false, error: 'No such endpoint' });
    } catch (err) {
      sendJson(res, 200, { ok: false, error: err.message, log: err.log || null });
    }
    return;
  }
  for (const [prefix, dir] of Object.entries(STATIC)) {
    if (!url.pathname.startsWith(prefix)) continue;
    const file = path.resolve(dir, '.' + decodeURIComponent(url.pathname.slice(prefix.length - 1)));
    if (!file.startsWith(dir + path.sep)) break;
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404).end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
    return;
  }
  res.writeHead(404).end('Not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Awesome App Store (web mode): http://127.0.0.1:${PORT}/src/renderer/index.html#t=${TOKEN}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await engine.shutdown(); process.exit(0); });
