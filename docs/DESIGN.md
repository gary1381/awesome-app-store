# Awesome App Store — design

## The problem

GitHub holds hundreds of thousands of useful programs, but most of them are
not packaged for ordinary people. A README says "clone, install Python 3.11,
create a venv, `pip install -e .`, set `PORT`, run `uvicorn`…". Package stores
(Flathub, Homebrew, the Microsoft Store) only carry the small share of projects
whose maintainers did the packaging work, and the rest stay out of reach.

Awesome App Store makes any repository usable without packaging work from the
maintainer and without a terminal for the user.

## The approach: Probe → Plan → Prove, and every app gets a face

```
 GitHub repo ──► 1. PROBE ──► 2. PLAN ──────────► 3. PROVE ──► 4. FACE
                 facts        typed recipe          smoke test    how the user uses it
                 (3 API       from a strategy       on this       GUI → native window
                  calls)      ladder, ranked        computer      web → app window
                                                    → "verified"  CLI → generated form
```

### 1. Probe — read the repo without cloning it

One repo costs three GitHub API calls (repo, root listing, releases), or two
when it was opened from search results, whose repo object is cached as the
first answer. Search has its own budget (10 a minute without a token), and the
lookup count in the sidebar shows only the hourly one. Manifest
files come from `raw.githubusercontent.com`, which is outside the API limit.
Responses are cached with ETags, so a repeat visit returns `304` and does not
count against the limit. A cached answer under a day old is shown at once and
refreshed in the background (stale-while-revalidate), so an app page opens in
about 25 ms the second time. Update checks skip that shortcut and always ask
GitHub.

The probe collects **facts**: languages, topics, license, stars, last push,
release assets (names, sizes, `sha256` digests), and the contents of
`package.json`, `pyproject.toml`, `setup.cfg`, `requirements.txt`,
`Cargo.toml`, `go.mod`, compose files, `Dockerfile` and the README.

### 2. Plan — a strategy ladder produces a *typed recipe*

Each strategy looks at the facts and offers zero or more candidates with a
confidence, a cost, the runtime it needs, and the kind of app it produces:

| Strategy | Detects | Install | Confidence | Typical apps |
|---|---|---|---|---|
| `release-binary` | release asset for this OS/arch (AppImage, tar.gz, zip, raw binary, exe, dmg, deb) | download, check sha256, extract | 0.92 (0.75 pre-release) | fzf, ripgrep, KeePassXC |
| `pypi` | Python scripts **and** the PyPI project links back to this repo | `uv tool install` into the app's own folder | 0.88 | httpie |
| `npm` | `package.json` with `bin` **and** the npm package links back | `npm install --prefix <app>` | 0.84 | Node CLIs |
| `release-web` | release zip with an `index.html` | download, extract, serve locally | 0.74 | CyberChef |
| `container` | a `docker run` line in the README with a namespaced image the README doesn't build itself | pull image, map port + volumes | 0.68 (0.45 if it needs a GPU) | self-hosted web apps |
| `python-git` | Python package with scripts, not on PyPI | `uv tool install git+…@ref` | 0.62 | small Python tools |
| `python-app` | `requirements.txt` + Gradio/Streamlit/Flask/FastAPI entry file | `uv venv` + `uv pip install` | 0.55 | ML demos, dashboards |
| `static-site` | an `index.html` at the top of the repo (no `package.json`) | serve locally | 0.5 | small web tools |
| `cargo` | `Cargo.toml` binary (or crates.io `bin_names`), toolchain present | `cargo install`, 2 cores | 0.5 crates.io / 0.4 git | tools with no releases |
| `node-app` | `package.json` with a start script | `npm ci` + start on a free port | 0.42 | Node web apps |
| `container-build` | a `Dockerfile` | `podman build` | 0.4 | apps with no published image |
| `go` | `go.mod` with a `main` package, toolchain present | `go install`, 2 cores | 0.4 | tools with no releases |

A strategy that can't run on this computer (no Rust toolchain, no container
engine) still shows up, greyed out, with the reason. Compose files are read
but not installed yet (see the roadmap). A project's website is a link on its
page, not an install route.

The best candidate becomes the **Install** button. The others stay under
**Other ways to install**.

The output is a **recipe**: a short JSON list of *typed* steps (`download`,
`extract`, `appimage-unpack`, `find-entry`, `uv-tool`, `npm-install`,
`container-pull`, `cargo-install`, … 18 types in all), never a free shell
script. The validator refuses unknown step types, downloads from hosts other
than GitHub, file names with paths in them, and commands containing `..`. Typed steps have three consequences:

* **The plan can be shown in plain words before anything runs** ("Download
  `fzf-0.56-linux_amd64.tar.gz`, 1.6 MB, checked against GitHub's sha256").
* The engine knows what each step touches, so every app stays in **its own
  folder**. Nothing needs `sudo`, nothing is written outside the app folder,
  and uninstalling deletes one folder.
* A recipe that worked can be **saved and shared** as a file. A shared recipe
  wins over an inferred one, the same way a Homebrew formula would.

### 3. Prove — verify on *this* computer

After installing, the engine runs a smoke check: `--version` or `--help` for a
CLI, a port check for a web app, a successful exec for a GUI binary. A pass
marks the app **Verified on this computer**, with the check it ran. A failure
shows the log and offers the next strategy on the ladder.

### 4. Face — every kind of project becomes usable

| App kind | What the user gets |
|---|---|
| GUI program | launched as a normal window (AppImages are unpacked at install time, so FUSE isn't needed) |
| Web app / server | started on a free local port, then opened in its own app window. A self-hosted web tool now behaves like a desktop app |
| Static web app | served by the store's built-in local server, opened in an app window |
| Command-line tool | **CLI Studio**: the store runs `--help`, parses it into a form (flags, options, choices, file pickers, subcommands), runs the command and streams the output. Power users can still open a terminal with the app on `PATH` |

CLI Studio covers the largest group of projects. Most GitHub tools are
command-line programs, and a parsed `--help` page puts them within reach of
people who never use a terminal.

## Safety

The store runs code from the internet, so it shows what it will do before it
does it and keeps each app in its own space.

* **Plan preview**: every step is listed before Install.
* **Trust panel**: stars, age, last activity, archived flag, license, fork,
  whether the download has a sha256 digest, and whether the PyPI/npm package
  links back to the same repo (this guards against name-squatting). It also
  flags recipes that run the project's own build or setup scripts (Python
  builds, npm `postinstall`). The panel informs; it never blocks.
* **Sandboxed runs** (Linux, bubblewrap): CLI and web apps see their own folder,
  a private home folder, read-only system files, and the network. They see
  nothing else unless the user grants it. Picking a file in CLI Studio grants
  that file's folder for that run only, much like a phone app permission.
  The whole home folder and `/` are never granted. GPU device nodes (NVIDIA,
  AMD `kfd`, `/dev/dri`) are passed through, so local AI web apps still get
  CUDA/ROCm. Containers are sandboxed by podman. Desktop (GUI) programs run
  with the user's normal rights, and the trust panel says so.
* **Rollback**: a reinstall or update moves the old version aside, and puts
  it back if any step or the smoke test fails.
* **Polite installs**: builds and installs use at most 2 CPU cores (configurable)
  at low priority, so installing never freezes the computer.

## Discovery

* **Shelves**: a small curated catalog of known-good apps by category.
* **Awesome lists**: any `awesome-*` list (awesome-selfhosted, awesome-cli-apps,
  …) is parsed into a browsable shelf, with its section headings as
  categories. The name of the store comes from this feature. The parser reads
  plain entries, bold entries and badge entries
  (`[![Open-Source Software][oss icon]](github link) [Name](website) - text`).
* **Lists are not apps**: a repo named like a list (`awesome-*`, `*-awesome`,
  or topic `awesome-list`) opens as a shelf, not an app page. A list of lists
  (`sindresorhus/awesome`) opens each entry as a list. An app page whose
  README holds 15 or more repo links and has no install route offers
  **Browse the list** instead of "no install route".
* **Search**: GitHub search, sorted by stars, with archived repos hidden.
* **Paste a link**: any `github.com/owner/repo` URL goes straight to its page.

## Architecture

```
src/engine/     pure Node, no Electron, unit-tested
  github.js       API client: ETag disk cache, optional token, rate-limit info
  platform.js     OS/arch detection, release-asset scoring
  probe.js        repo → facts
  strategies.js   facts → ranked candidates → recipe
  recipe.js       validation + plain-words description of each step
  installer.js    runs typed steps; progress events; polite CPU; sha256
  runner.js       launch/stop, free ports, port wait, output → URL detection
  sandbox.js      bubblewrap argument builder
  helpparse.js    --help text → form schema
  library.js      installed-app registry
  catalog.js      bundled shelves + awesome-list parser
  trust.js        trust signals
  index.js        Engine facade (methods + events)
src/main/       Electron main process: windows, IPC bridge to the engine
src/renderer/   UI (plain HTML/JS, no build step)
src/server.js   the same UI and engine over HTTP (web mode, token-protected)
src/cli/aas.js  command line: aas status | search | plan | install | list | form | run | remove | awesome
```

The renderer talks to the engine through a single `invoke(method, args)` call
plus an event stream. In Electron that bridge is IPC. In web mode it is
`fetch` plus Server-Sent Events. The UI code doesn't change between the two.

## Data layout

```
~/.local/share/awesome-app-store/        (AAS_HOME overrides)
  library.json                 installed apps
  cache/github/                ETag cache
  runtimes/uv, python, node    runtimes the store fetched for itself
  apps/<owner>__<repo>/
    recipe.json  log.txt
    dl/  pkg/  bin/  env/  data/  home/   (home = the sandboxed app's private $HOME)
```

The store can fetch its own runtimes. If `uv` is missing, it installs uv from
`astral-sh/uv` releases with its own `release-binary` strategy.

## Status (2026-11-19, Linux x64)

| Area | State | How it was checked |
|---|---|---|
| Release binaries (tar.gz, raw binary, AppImage) | works | e2e: fzf, ripgrep, yt-dlp, KeePassXC verified |
| PyPI via uv | works | e2e: httpie `http --version` |
| Release web bundle | works | e2e: CyberChef served (HTTP 200), opened in an app window |
| Container from README | works | it-tools on a free port, page title checked |
| Python web app (Streamlit) | works | demo-uber-nyc-pickups sandboxed, health check 200 |
| Sandbox | works | e2e: rg sees a granted folder, not the real home; GPU visible inside |
| Awesome lists | works | Awesome-Linux-Software: 780 apps in 112 sections (badge format); sindresorhus/awesome: every entry opens as a list |
| CLI Studio | works | forms for rg, bat, fzf, uv, httpie, podman, ls fixtures; rg run from the UI |
| Packaged app | works | AppImage + .deb built; AppImage launched |
| npm, node-app, cargo, go, container-build, static-site | coded, unit-tested | not run end to end yet |
| GUI launch through the store | partly | executable check only; window not opened by the test |
| Windows, macOS | coded | not tested |
| Compose | not built | roadmap |

Tests: `npm test` 22/22 offline; `AAS_E2E=1 npm run test:e2e` 9/9 against
GitHub.

### GitHub lookups

| Signed in? | Hourly lookups | New app pages an hour | How |
|---|---|---|---|
| No | 60 | about 20–30 (2–3 lookups each) | default |
| GitHub CLI login | 5,000 | about 2,000 | Settings → *Use my GitHub CLI login* (token read from `gh auth token` at start, kept in memory, never saved) |
| Token | 5,000 | about 2,000 | Settings, or `GITHUB_TOKEN` / `GH_TOKEN` |

Pages opened in the last day load from the cache and cost nothing. The token
is sent only to `api.github.com`, never with downloads or raw files.

## Roadmap after the MVP

1. **Recipe assistant (optional, the user's own API key)**: when no strategy
   is confident, a small model reads the README and proposes a recipe in the
   same typed-step schema. The proposal goes through the same plan preview,
   sandbox and smoke test.
2. **Shared recipe index**: a git repo of verified recipes, keyed by repo and
   platform. Recipes there carry a "verified by N users" count.
3. **Compose apps**: `compose.yaml` / `docker-compose.yml` are already read
   by the probe; the next strategy runs them with `podman compose up`, with
   ports bound to 127.0.0.1.
4. **Keep the previous version**: updates already roll back on failure; the
   next step is keeping the old version after a successful update, so the
   user can switch back.
5. Batch installability badges in search results (GraphQL, when a token is set).
6. Signed Windows/macOS builds and a CI release pipeline.
