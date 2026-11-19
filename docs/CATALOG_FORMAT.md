# Curated catalog format (`catalog/curated.json`)

The curated catalog is what simple mode shows. It is built on a server (or in
CI) by `tools/curate/`, signed, and read by the app. The app never needs the
GitHub API to show or install a curated app: every install is a pinned recipe.

## Files

| File | Committed | What |
|---|---|---|
| `catalog/curated.json` | yes | the catalog (UTF-8 JSON, 2-space indent) |
| `catalog/curated.json.sig` | yes | base64 Ed25519 signature over the exact bytes of `curated.json` |
| `catalog/catalog-key.pub.pem` | yes | public key the app checks the signature with |
| `.keys/catalog-ed25519.pem` | **never** (git-ignored) | private signing key; in CI it is the secret `CATALOG_SIGNING_KEY` |
| `catalog/tasks.json` | yes | the "I want to…" categories (`id`, `zh`, `en`, `icon`, `flathub`, `keywords`) |

The app refuses a catalog whose signature doesn't verify, and falls back to the
copy bundled with the app.

## Top level

```json
{
  "schema": 1,
  "generatedAt": "2026-11-19T08:00:00Z",
  "verification": { "linux": "2026-11-19T08:30:00Z", "windows": null, "mac": null },
  "sources": { "flathub": 400, "homebrew": 7837, "scoop": 2100, "awesome": 3, "github": 380, "repology": 380 },
  "weights": { "usage": 0.30, "maturity": 0.20, "maintenance": 0.20, "friendly": 0.15, "install": 0.15 },
  "apps": [ App, ... ]
}
```

`verification.<os>` is when installs were last verified on that OS (null: never).
When it is null the app shows pinned apps for that OS as "not yet verified";
once it is set, only apps whose `platforms.<os>.verified.ok` is true are shown.

## App

```json
{
  "id": "kde/krita",
  "name": "Krita",
  "name_zh": "Krita",
  "summary": "Digital painting, creative freedom",
  "summary_zh": "自由开源的数字绘画软件",
  "summary_zh_source": "flathub",
  "note_zh": "画插画、漫画的首选，免费也够专业。",
  "note_en": "A first choice for illustration and comics; free yet professional.",
  "note_source": "draft",
  "tasks": ["draw", "photo"],
  "kind": "gui",
  "icon": "https://…/krita.png",
  "screenshots": ["https://…/1.png"],
  "homepage": "https://krita.org/",
  "github": "KDE/krita",
  "license": "GPL-3.0-or-later",
  "usage": "very-high",
  "signals": {
    "flathubInstalls": 52000, "brewInstalls30d": 4100, "githubDownloads": 120000,
    "repologyRepos": 60, "stars": 9000, "lastRelease": "2026-10-01T00:00:00Z", "archived": false
  },
  "score": 0.83,
  "scoreParts": { "usage": 0.9, "maturity": 0.8, "maintenance": 1, "friendly": 0.8, "install": 0.5 },
  "platforms": {
    "linux":   { "source": "github-release", "recipe": Recipe, "verified": { "ok": true, "at": "…", "check": "exec", "output": "" } },
    "windows": { "source": "scoop",          "recipe": Recipe, "verified": null },
    "mac":     { "source": "homebrew",       "recipe": Recipe, "verified": null }
  },
  "scan": null
}
```

* `id`: lowercase `owner/repo` when the project is on GitHub, otherwise
  `app/<slug>` (slug: lowercase letters, digits and `-`).
* `summary_zh_source` / `note_source`: `flathub` (translation from Flathub),
  `draft` (machine-written, needs an editor), or `editor`.
* `note_zh` / `note_en`: only for the top 3 apps of each task; may be absent.
* `usage`: `very-high` | `high` | `medium` | `low`, from usage signals. The app
  shows it as words ("很多人在用"), never as star counts.
* A platform key is absent when there is no pinned recipe for that OS.
* `scan`: null, or `{ "virustotal": { "malicious": 0, "suspicious": 0, "at": "…" } }`.
* `agent`: optional, what AI agents may do with the app (see [Agent](#agent-what-ai-agents-may-do)).

## Recipe (pinned)

Same shape as an inferred recipe (see `src/engine/recipe.js`), with these rules:

* every `download` step has `sha256` (64 hex chars) and `size` when known;
* `download.url` may be any `https://` host, because the hash is fixed and the
  catalog is signed (inferred recipes stay limited to GitHub hosts);
* `strategy` is `pinned-github`, `pinned-scoop` or `pinned-homebrew`;
* `find-entry` may carry `entry`, an exact path inside the unpacked folder
  (from a Scoop `shortcuts`/`bin` or a cask `app` artifact), plus `kind`.
* `find-system` uses an app the computer already has (strategy `pinned-system`,
  `version: "system"`, platform `source: "system"`): `names` are program
  names looked up on `PATH`; `paths` (pinned recipes only) are absolute
  places to try, such as `C:\Program Files\LibreOffice\program\soffice.exe`.
  The store links the program into the app's folder and checks it with
  `--version`; removing the app removes only the link.

```json
{ "schema": 1, "repo": "app/libreoffice", "strategy": "pinned-system", "version": "system",
  "steps": [{ "type": "find-system", "names": ["soffice", "libreoffice"], "label": "LibreOffice", "kind": "gui" }],
  "launch": { "kind": "gui" } }
```

```json
{ "schema": 1, "repo": "kde/krita", "strategy": "pinned-scoop", "version": "5.3.4",
  "steps": [
    { "type": "download", "url": "https://download.kde.org/…/krita-x64-5.3.4.zip", "file": "krita-x64-5.3.4.zip", "sha256": "…", "size": 190000000 },
    { "type": "extract", "file": "krita-x64-5.3.4.zip" },
    { "type": "find-entry", "entry": "krita-x64-5.3.4/bin/krita.exe", "kind": "gui" }
  ],
  "launch": { "kind": "gui" } }
```

Accepted downloads: Linux AppImage / tar.gz / zip from GitHub releases;
Windows portable `.zip` or a bare portable `.exe` (no installers, no `.7z`);
Mac `.dmg` or `.zip` holding a `.app` (no `.pkg`).

## Agent: what AI agents may do

Reviewed by a person in `catalog/agent-verbs.json` (keyed by app id), copied
into each app's `agent` field by the catalog build, and checked every night by
`tools/agent-check/check.js`. The store's MCP server and `aas do` offer these
verbs; `src/engine/agent.js` validates them (`validateAgent`) and enforces the
rules. Design and research: [AGENT_INTERFACES.md](AGENT_INTERFACES.md).

```json
"agent": {
  "sensitive": false,
  "verbs": [
    { "name": "convert_document",
      "summary": "Convert a document … to another format, with no window",
      "summary_zh": "把文档……转换成其他格式，不打开窗口",
      "exec": "@launch",
      "args": ["--headless", "-env:UserInstallation={profile_url}", "--convert-to", "{to}", "--outdir", "{out}", "{file}"],
      "input": {
        "file": { "type": "string", "format": "file", "description": "The document to convert" },
        "to": { "type": "string", "enum": ["pdf", "docx", "odt"], "description": "Format to convert to" }
      },
      "required": ["file", "to"],
      "output": "files", "expect": { "files": 1, "ext": "{to}" },
      "safety": "creates-files", "network": false, "timeoutSec": 180,
      "check": { "input": { "file": "@fixture/hello.txt", "to": "pdf" }, "expect": { "files": 1, "kind": "pdf" } } }
  ]
}
```

| Verb field | Meaning |
|---|---|
| `name` | snake_case, unique in the app |
| `summary`, `summary_zh` | what it does, for agents and for the Settings panel |
| `way` | `cli` (default): run a program; `url`: start the app's local web page and return its address plus `url` (a `#…` or `?…` part) |
| `exec` | `@launch` (the app's own program) or a program name inside the app (`keepassxc-cli`). Never a path |
| `args` | argument list, no shell. `"{name}"` is an input; `{ "if": "name", "args": […] }` is kept only when that input is set and not `false`; an arg that is only `"{name}"` is dropped when that optional input is missing. Store values: `{out}` (this run's folder), `{profile}` and `{profile_url}` (a private settings folder for the app) |
| encodings | `{x\|base64}`, `{x\|uri}`, chained left to right: `{input\|base64\|uri}` |
| `input` | JSON-schema-like properties: `type` string, integer, number, boolean or array; `enum`, `minimum`, `maximum`, `pattern`, `default`; `format: "file"` (a path in the AI workspace) or `"uri"` (http/https only). String values may not start with `-` unless the input says `"dash": true` |
| `output` | `text`, `json` (stdout parsed; one object per line becomes a list) or `files` |
| `expect` | when a run counts as done: `files` (at least N non-empty files), `ext`, `kind` (pdf, png, jpeg, zip, ogg, mp4, webm, text…), `stdout` (regex) |
| `safety` | `read-only`, `creates-files`, `modifies-documents`, `network` or `opens-window` |
| `network` | the app may use the internet during the run (otherwise it runs with none, where the sandbox allows) |
| `timeoutSec` | 1–3600, default 120 |
| `os` | per-OS replacements for `exec` and `args`: `{ "windows": { "exec": "keepassxc-cli", "args": […] } }` |
| `check` | the nightly task: `input` (`@fixture/hello.txt`, `hello.html` or `hello.csv` for files) and `expect` (as above, plus `page` for `url` verbs) |

* `sensitive: true` (password managers, mail, money): every verb starts off and
  the person turns each on in Settings → AI agents; there are no generic verbs,
  files cannot be opened in the app, and the activity log keeps input names only.
* Every app also gets generic verbs from its kind: `help` and `run` (any
  arguments, in a fresh folder, sandbox required) for command-line apps, and
  `open_page` for web apps.
