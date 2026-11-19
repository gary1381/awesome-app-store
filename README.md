# Awesome App Store

A desktop app that finds open-source projects on GitHub, installs them with
one click, and gives each one a way to use it, even the command-line tools.

| Discover | App page | CLI Studio |
|---|---|---|
| ![Discover](docs/screenshots/01-discover.png) | ![Details](docs/screenshots/02-details.png) | ![CLI Studio](docs/screenshots/05-studio.png) |
| **My apps** | **A web app in its own window** | |
| ![My apps](docs/screenshots/03-library.png) | ![CyberChef window](docs/screenshots/04-cyberchef-window.png) | |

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
* The trust panel shows stars, age, activity, license, checksum, registry
  link, and whether install scripts run.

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
npm test             # offline unit tests: asset choice, --help parsing, manifests, recipes, sandbox, an offline install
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
| keepassxreboot/keepassxc | AppImage, unpacked | desktop | verified (program present) |
| CorentinTh/it-tools | container from README (podman) | web | page served on a free port |
| streamlit/demo-uber-nyc-pickups | Streamlit app, uv venv | web | sandboxed, `/_stcore/health` 200 |

## Layout

```
src/engine/    Node engine, no Electron: probe, strategies, installer, runner, sandbox, --help parser
src/main/      Electron main process + preload bridge
src/renderer/  the UI (plain HTML/CSS/JS)
src/server.js  web mode
src/cli/aas.js command line
catalog/       curated shelves and awesome lists
test/          unit tests, --help fixtures, network e2e tests
```
