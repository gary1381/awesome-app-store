# Awesome App Store

[中文说明](README.zh-CN.md)

An app store, not a link list: a desktop app that finds open-source projects
on GitHub, installs them with one click, and gives each one a way to use it,
even the command-line tools.

Free for everyone, with no bundled software, no pop-up ads and no telemetry.
Apps are ranked by how good they are, never by payment.

| Discover | App page | CLI Studio |
|---|---|---|
| ![Discover](docs/screenshots/01-discover.png) | ![Details](docs/screenshots/02-details.png) | ![CLI Studio](docs/screenshots/05-studio.png) |
| **My apps** | **A web app in its own window** | |
| ![My apps](docs/screenshots/03-library.png) | ![CyberChef window](docs/screenshots/04-cyberchef-window.png) | |

## Simple mode (the default)

For people who don't know GitHub. The store opens on "想用电脑做什么？" ("What do you want to do?"): a task grid, an ask box, and around 200 curated apps. Each app comes with a signed, checksummed recipe for each OS and is checked by actually installing it. The interface is in Chinese or English. "Advanced mode" (Settings) shows everything below.

| Home | App page | First run |
|---|---|---|
| ![Simple home](docs/screenshots/06-simple-home-zh.png) | ![Simple app page](docs/screenshots/07-simple-app-zh.png) | ![Welcome](docs/screenshots/09b-simple-welcome-picks-zh.png) |

- How the apps are chosen: [docs/CURATION.md](docs/CURATION.md)
- Catalog format: [docs/CATALOG_FORMAT.md](docs/CATALOG_FORMAT.md)
- Download mirror: [tools/mirror/README.md](tools/mirror/README.md)
- Builds and self-update: [docs/RELEASE.md](docs/RELEASE.md)
- What is done and what needs a purchase or decision: [docs/PRODUCT_PLAN.md](docs/PRODUCT_PLAN.md)
- Plan for publishing the project as open source: [docs/OPEN_SOURCE_PLAN.md](docs/OPEN_SOURCE_PLAN.md)

## How it works

Most GitHub projects aren't packaged for ordinary users. The store doesn't
wait for maintainers to package them. For each repo it runs four stages:

1. **Probe**: reads the repo's releases, manifests and README through three
   GitHub API calls, without cloning anything.
2. **Plan**: a ladder of strategies (ready-made build, web bundle, PyPI, npm,
   container, Python web app, Rust/Go source build) turns those facts into
   ranked **recipes**. A recipe is a list of *typed* steps, never a shell
   script, so it can be shown in plain words, checked, and kept inside the
   app's own folder.
3. **Prove**: after installing, a smoke test (`--version`, a port check, an
   executable check) marks the app *Verified on this computer*.
4. **Use**: each kind of app gets its own way in:
   * desktop programs open as normal windows (AppImages are unpacked, so FUSE isn't needed),
   * web apps and containers start on a free local port and open in their own app window,
   * command-line tools open in **CLI Studio**, a form generated from their `--help`.

The full design is in [docs/DESIGN.md](docs/DESIGN.md).

## Safety

* Plan preview: every step is listed before Install.
* Each app gets its own folder (`~/.local/share/awesome-app-store/apps/<owner>__<repo>`).
  Nothing needs `sudo`, and Uninstall deletes the folder.
* Downloads are checked against GitHub's sha256 digest. A mismatch stops the
  install and puts back the previous version.
* A PyPI or npm package is used only when the registry entry links back to
  the same repo, which guards against name-squatting.
* On Linux, CLI and web apps run in a **bubblewrap sandbox**. They see their
  own folder, a private home and read-only system files, plus the files you
  choose in CLI Studio. GPUs stay visible, so local AI apps can use CUDA.
  Desktop programs run with your normal rights.
* Installs use at most 2 CPU cores at low priority (configurable).
* No telemetry. The store connects only to: GitHub (project facts,
  downloads, store updates); the download hosts named in each recipe;
  PyPI, npm, crates.io and nodejs.org when an install needs them; Flathub
  (app icons and screenshots); the catalog URL and any mirror you set in
  Settings.
* The trust panel shows stars, age, activity, license, checksum, registry
  link, and whether install scripts run.

## Use it from an AI agent

Claude Code, Codex, Cursor and other agents can find, install and **use**
the apps through the store's MCP server, with no window opening. For example,
an agent can convert a document with LibreOffice, read a video's details or
download it with yt-dlp, or make a password with KeePassXC.

```bash
claude mcp add awesome-app-store -- node /path/to/awesome-app-store/src/cli/aas.js mcp
```

Settings → **AI agents** shows the exact line for Claude Code, Codex
(`~/.codex/config.toml`) and JSON-configured agents, plus what agents did
recently. Installed builds start the server themselves: with the AppImage it
is `<path to the .AppImage> --aas-mcp`.

* **Few tools.** Agents see six tools: `find_app`, `list_apps`, `app_tools`,
  `app_run`, `install_app` and `open_app`. `app_tools` lists an app's
  **verbs**, each with a typed input, and `app_run` runs one. Verbs come
  reviewed in the signed catalog ([format](docs/CATALOG_FORMAT.md#agent-what-ai-agents-may-do)),
  and every command-line app also gets `help` and `run`.
* **Rules the store enforces:**
  * Files come only from the AI workspace (`~/AI Workspace`), and each run
    writes into a new folder there.
  * Inputs are typed and can't smuggle in options.
  * Apps run sandboxed, with time, size and 2-core limits.
  * Installing asks you first, in the agent's own window or as a banner in the store.
  * Password managers and other sensitive apps are off until you turn on a feature.
* **Agents without MCP** use the same verbs from a terminal:
  `aas find …`, `aas tools <app>`, `aas do <app> <verb> key=value`.
  `aas agent skill` prints a SKILL.md for them.

Research and design: [docs/AGENT_INTERFACES.md](docs/AGENT_INTERFACES.md).

## Run it

```bash
npm install
```

```bash
npm start
```

Other ways to run it:

```bash
npm run web          # same UI in a browser at 127.0.0.1:4785 (token-protected)
```

```bash
node src/cli/aas.js plan BurntSushi/ripgrep     # command line: search | plan | install | run | form | list | remove
```

Set `AAS_HOME` to keep the data somewhere else.

Without signing in, GitHub allows 60 lookups an hour, and a new app page uses
2–3 of them (pages opened in the last day are free). To raise that to 5,000,
tick **Use my GitHub CLI login** in Settings if `gh` is signed in, or paste a
token there, or set `GITHUB_TOKEN`.

Awesome lists open as shelves, not app pages. Inside a list of lists (such as
`sindresorhus/awesome`), each entry opens as a list too.

## Build installers

```bash
npm run dist         # Linux: AppImage + .deb in dist/
```

`npm run dist:win` and `npm run dist:mac` build on Windows and macOS. Those
two platforms are coded for (asset choice, zip/dmg/exe handling) but have not
been tested yet.

## Tests

```bash
npm test             # offline unit tests: asset choice, --help parsing, manifests, recipes, sandbox, an offline install,
                     # the curated catalog, the agent layer and the MCP server
```

```bash
AAS_E2E=1 npm run test:e2e    # real installs from GitHub into a temporary folder
```

## Tested on Linux x64 (Ubuntu 22.04)

| Repo | Route the store chose | Kind | Result |
|---|---|---|---|
| junegunn/fzf | release tar.gz | CLI | verified (`fzf --version`) |
| BurntSushi/ripgrep | release tar.gz (musl) | CLI | verified; CLI Studio run sandboxed |
| sharkdp/bat | release tar.gz, installed from the UI | CLI | verified |
| yt-dlp/yt-dlp | bare release binary | CLI | verified |
| httpie/cli | PyPI via uv (links back to repo) | CLI | verified (`http --version`) |
| gchq/CyberChef | release web bundle | web | verified; opens in an app window |
| keepassxreboot/keepassxc | AppImage, unpacked | desktop | 2.7.12 verified; 2.8.0 now fails the check (needs glibc 2.38, Ubuntu 22.04 has 2.35) |
| CorentinTh/it-tools | container from README (podman) | web | page served on a free port |
| streamlit/demo-uber-nyc-pickups | Streamlit app, uv venv | web | sandboxed, `/_stcore/health` 200 |

## Layout

```
src/engine/    Node engine, no Electron: probe, strategies, installer, runner, sandbox, --help parser,
               curated catalog, agent layer (agent.js rules, agent-hub.js entry points)
src/mcp/       MCP server for AI agents (aas mcp)
src/main/      Electron main process + preload bridge
src/renderer/  the UI (plain HTML/CSS/JS)
src/server.js  web mode
src/cli/aas.js command line
catalog/       signed curated catalog, task list, agent verbs, shelves and awesome lists
tools/         catalog build (curate/), download mirror (mirror/), nightly verb check (agent-check/)
test/          unit tests, --help fixtures, network e2e tests
```

## Contributing and license

- How to help, suggest an app or fix a Chinese summary: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security problems: [SECURITY.md](SECURITY.md), reported privately
- Code: [MIT](LICENSE). Catalog data written here: [CC0](catalog/LICENSE.md); data from Flathub, Homebrew and Scoop keeps its source's terms.
- App names and logos belong to their projects.
