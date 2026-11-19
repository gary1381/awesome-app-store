#!/usr/bin/env node
// A download mirror that fills itself: the first request for a catalog file
// fetches it from its origin (passing bytes on as they arrive), checks the
// sha256 and keeps it; later requests are served from disk. Files the signed
// catalog doesn't list get 404, so this is not an open proxy.
//
//   node tools/mirror/server.js --catalog catalog --cache /srv/aas-mirror [--port 8080] [--prefix /aas]
//
// Put it behind a TLS reverse proxy (Caddy, nginx) or a CDN; users enter
// https://<that host><prefix> under Settings → Download mirrors.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { readCatalog, catalogFiles, isCached, fetchVerified, cachePath } from './lib.js';

export function createMirror({ catalogDir, cacheDir, prefix = '', fetchImpl = globalThis.fetch, reloadMs = 10 * 60_000, log = () => {} }) {
  let cat = readCatalog(catalogDir);
  let files = catalogFiles(cat);
  const inflight = new Map();
  const timer = reloadMs ? setInterval(() => {
    try { cat = readCatalog(catalogDir); files = catalogFiles(cat); } catch (err) { log(`catalog reload failed, keeping the old one: ${err.message}`); }
  }, reloadMs) : null;
  timer?.unref();

  function serveFile(res, file, head) {
    const size = fs.statSync(file).size;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'Cache-Control': 'public, max-age=86400' });
    if (head) return res.end();
    fs.createReadStream(file).pipe(res);
  }

  // Pass bytes on while caching, but hold the last chunk back until the sha256
  // matched: a bad file never reaches the client complete.
  async function fetchAndServe(res, key, f) {
    let held = null;
    const send = async (chunk) => {
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/octet-stream', ...(f.size ? { 'Content-Length': f.size } : {}), 'Cache-Control': 'public, max-age=86400' });
      if (!res.write(chunk)) {
        await new Promise((r) => {
          const done = () => { res.off('drain', done); res.off('close', done); r(); };
          res.on('drain', done);
          res.on('close', done);
        });
      }
    };
    const job = fetchVerified(cacheDir, key, f, { fetchImpl, onChunk: async (chunk) => { if (held) await send(held); held = chunk; } });
    inflight.set(key, job.catch(() => null));
    try {
      await job;
      if (held) await send(held);
      if (!res.headersSent) res.writeHead(200, { 'Content-Length': 0 });
      res.end();
      log(`cached ${key}`);
    } catch (err) {
      log(`failed ${key}: ${err.message}`);
      if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('origin failed or file did not match the catalog\n'); }
      else res.destroy();
    } finally {
      inflight.delete(key);
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const pathname = (req.url || '/').split('?')[0];
      if (pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, generatedAt: cat.generatedAt, files: files.size }));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      if (prefix && !pathname.startsWith(prefix + '/')) { res.writeHead(404); return res.end(); }
      const key = pathname.slice(prefix.length + 1);
      const f = files.get(key);
      if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not in the catalog\n'); }
      if (inflight.has(key)) await inflight.get(key);
      if (isCached(cacheDir, key, f.sha256)) return serveFile(res, cachePath(cacheDir, key), req.method === 'HEAD');
      if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': 'application/octet-stream', ...(f.size ? { 'Content-Length': f.size } : {}) }); return res.end(); }
      await fetchAndServe(res, key, f);
    } catch (err) {
      log(`error: ${err.message}`);
      if (!res.headersSent) { res.writeHead(500); res.end(); } else res.destroy();
    }
  });
  server.on('close', () => clearInterval(timer));
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const o = { catalog: 'catalog', cache: null, port: 8080, host: '127.0.0.1', prefix: '' };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (!(k in o)) { console.error(`unknown option ${argv[i]}`); process.exit(2); }
    o[k] = argv[++i];
  }
  if (!o.cache) { console.log('usage: node tools/mirror/server.js --catalog <dir> --cache <dir> [--port 8080] [--host 127.0.0.1] [--prefix /aas]'); process.exit(2); }
  const server = createMirror({ catalogDir: o.catalog, cacheDir: o.cache, prefix: o.prefix.replace(/\/$/, ''), log: (m) => console.log(new Date().toISOString(), m) });
  server.listen(Number(o.port), o.host, () => console.log(`mirror on http://${o.host}:${o.port}${o.prefix}/  (catalog ${o.catalog}, cache ${o.cache})`));
}
