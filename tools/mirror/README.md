# Download mirror

Where GitHub is slow (mainland China, some schools and companies), the store can download through a mirror. In the app this is **Settings → Download mirrors**, with one address per line.

The app asks a mirror for a file at `<mirror>/<host>/<path>`. For example, `https://github.com/o/r/releases/download/v1/a.zip` becomes `https://mirror.example.cn/aas/github.com/o/r/releases/download/v1/a.zip`.

It uses mirrors only for files whose sha256 the signed catalog records, and checks every file again on arrival. If a mirror is down or serves the wrong file, the app quietly falls back to the next mirror and then to the original host. Because of that check, a mirror cannot change what gets installed.

## Two ways to run one

| | Static (prefetch) | On demand (server) |
|---|---|---|
| Command | `node tools/mirror/prefetch.js --catalog catalog --out /srv/aas-mirror --jobs 2 --prune` | `node tools/mirror/server.js --catalog catalog --cache /srv/aas-mirror --port 8080 --prefix /aas` |
| Fills | every catalog file, ahead of time (run after each new catalog) | each file on its first request, passing bytes on as they arrive |
| Serve with | any static host or CDN (object storage, nginx, Caddy) | behind a TLS reverse proxy or CDN |
| Disk | all files for all OSes (roughly 200 apps × 3 OSes × ~60 MB ≈ 35 GB) | only what users asked for |

Both can share one folder: prefetch at night, and the server fills any gaps during the day.

## Safety

- **Catalog files only.** The server answers only paths that the signed catalog lists with a sha256; everything else gets 404, so it is not an open proxy. It re-reads the catalog every 10 minutes and refuses a catalog whose signature fails.
- **A file is kept only after its sha256 matched.** While the first download is still arriving, the server holds back the last piece. A file that turns out wrong never reaches the client complete, and nothing is cached.
- **Paths cannot leave the folder.** Only `https` URLs with no query string, `..`, or backslash map to a path (`keyFor` in `lib.js`).

## Checked

- `test/mirror.test.js` covers catalog-only serving, the cache, a changed origin file, prefetch, and an app install through the mirror that never touches the origin.
- On 2026-11-19 a real run fetched yt-dlp from GitHub through the server: 41 MB in 12 s the first time, 0.07 s from cache, with sha256 matching the catalog.
