# Curation pipeline (`tools/curate/`)

Simple mode shows a short, curated list of open-source desktop apps that a
non-technical user can install with one click. This document says where that
list comes from, how apps are scored and picked, how their install recipes are
pinned and checked, and how to rebuild it. The output format is in
[CATALOG_FORMAT.md](CATALOG_FORMAT.md).

```
Flathub top 500 ─┐
Homebrew casks  ─┤                       GitHub GraphQL      Repology
Scoop buckets   ─┼─ join ─ candidates ── (license, stars, ── (distro   ── gates ── score ── select ── pinned ── Chinese ── curated.json ── sign
awesome lists   ─┘  by repo /           releases, assets)    count)                         per task   recipes   text
                    homepage / name                                                                       (probe)
                                                              verify.js (install on each OS) ── rescore ── re-sign
```

## Files

| Path | What |
|---|---|
| `tools/curate/build.js` | the whole build: collect → … → `catalog/curated.json` → sign |
| `tools/curate/verify.js` | installs every pinned recipe for the current OS with the store's own `Installer`, records the result |
| `tools/curate/merge.js` | merges verify results from several OSes (CI), rescores, signs |
| `tools/curate/sign.js` | Ed25519 key handling; `verifyCatalog(bytes, sigBase64, pubPem)` |
| `tools/curate/report.js` | the results tables below (and the chart) from the last build/verify |
| `tools/curate/lib/` | `fetch` (cache), `sources`, `github`, `join`, `tasks`, `score`, `select`, `recipes`, `catalog`, `text` |
| `tools/curate/data/overrides.json` | editor input: forced apps, task fixes, exclusions, per-task keyword rules |
| `tools/curate/data/zh.json` | Chinese summaries and the top-3 notes that Flathub cannot supply |
| `.github/workflows/catalog.yml` | nightly build → verify on Linux/Windows/Mac → merge, sign, publish |
| `test/curate.test.js` | offline tests (join, gates, score, recipes, selection, signature, the committed catalog) |

## Sources

| Source | Request | What we take | Politeness |
|---|---|---|---|
| Flathub | `api/v2/collection/popular` (pages of 100), then `api/v2/appstream/<id>` and `?locale=zh-Hans` | top 500 desktop apps by installs last month; license and `is_free_license`, FreeDesktop categories, screenshots, icon, homepage, `vcs_browser`, release dates, Chinese name/summary | one request at a time |
| Homebrew | `api/cask.json`, `api/analytics/cask-install/30d.json` | every cask (name, homepage, url, sha256, version, `app` artifact, variations); 30-day installs | 2 requests |
| Scoop | `codeload.github.com/ScoopInstaller/{Extras,Main}/tar.gz/master` | every manifest (url/hash/extract_dir/bin/shortcuts, scripts) | 2 tarballs, unpacked with `tar` into their own folder |
| Awesome lists | raw `README.md` of `luong-komorebi/Awesome-Linux-Software`, `jaywcjlove/awesome-mac`, `0PandaDEV/awesome-windows` | GitHub repos and their section titles (`parseAwesomeList`) | 3 requests |
| GitHub | GraphQL, 50 repos per query | stars, archived, license (`spdxId`), created/pushed dates, latest release date and assets (name, size, downloads, sha256 digest), owner avatar | ~85 queries; a batch that hits GitHub's per-query limit is asked again in halves |
| GitHub REST | `probe()` from `src/engine/probe.js` (3 calls) for selected apps only | release assets with digests, for the pinned recipes (`planCandidates`) | ≤ 320 repos a run |
| Repology | `api/v1/project/<name>` | number of distinct repositories that package the project | 1 request a second; cached a week; ≤ 450 lookups |

Every raw response is cached under `$CURATE_CACHE` (default `<tmp>/aas-curate-cache`),
so a rerun with `--cache-only` makes no network requests at all.

## Join

Records from all sources are joined into apps with a union-find:

1. same GitHub repo (lowercase `owner/repo`, from Flathub `vcs_browser`/homepage,
   a cask's url/homepage, a Scoop manifest's `checkver.github`/homepage/url);
2. else the same homepage (host + path, without scheme, `www.`, index page or
   trailing slash); a bare domain (`kde.org`) also needs a shared name word;
3. else the same normalized name, and then the homepages must share a domain.

A join that would put two Flathub apps, or two different GitHub repos, into one
app is refused. Repos under `flathub/`, `ScoopInstaller/` and `Homebrew/` are
packaging repos, never the app.

**Candidates** are joined apps with desktop evidence (a Flathub desktop app, a
cask that installs a `.app`, a Scoop manifest with a Start-menu shortcut) or an
awesome-list entry. An awesome-list-only project counts as a desktop app when its
latest release ships an AppImage or a dmg.

## Gates

An app must pass all four; the first one it fails is recorded (`gateFailures`
in the build report, examples in the results below).

| # | Gate | Passes when |
|---|---|---|
| 1 | license | GitHub reports an SPDX license (not `NOASSERTION`), or Flathub says `is_free_license`. Flathub saying "not free" wins over GitHub (this drops e.g. the proprietary builds of VS Code and Bitwarden). |
| 2 | archived | the GitHub repo is not archived, and Flathub does not mark the app end-of-life |
| 3 | release | a release within 730 days: GitHub `latestRelease.publishedAt` or the newest Flathub release timestamp. Unknown is a fail. (Scoop and Homebrew carry no per-app dates, so they cannot date a release.) |
| 4 | recipe | at least one pinned recipe that has not failed verification. Before an app is probed, its GitHub release file names (with digests) stand in for the Linux/Windows/Mac recipe; only real recipes reach the catalog. |

## Score

`score = 0.30·usage + 0.20·maturity + 0.20·maintenance + 0.15·friendly + 0.15·install`
(the contract's weights). Each part is 0…1:

| Part | Formula |
|---|---|
| usage | three signals, each `log10(1+x) / log10(1+p95)` capped at 1, where p95 is the 95th percentile over all apps that passed the gates: Flathub installs last month, Homebrew installs in 30 days, downloads of the latest GitHub release's assets. `usage = 0.6·max + 0.4·mean`, so a Windows-only or Mac-only app is not punished for missing the other stores, but breadth still counts. |
| maturity | `0.6·repology + 0.4·min(1, age/8 years)`; repology is the number of repositories packaging it, log-scaled like usage; age from the GitHub repo's creation (else the oldest Flathub release). |
| maintenance | 0 when archived; else `0.75·release + 0.25·push` (just `release` without GitHub). `release` is 1 for a release in the last 90 days, falling to 0 at 730 days; `push` is 1 for a push in the last 30 days, 0 at 365. |
| friendly | `0.25·GUI + 0.35·coverage + 0.2·screenshots + 0.2·Chinese summary on Flathub`. coverage weights the OSes by the users we expect: Windows 0.45, Mac 0.30, Linux 0.25. |
| install | the best OS: 1 when an install was verified, 0.5 when pinned but not verified yet, 0 when verification failed. |

`usage` (the word the app shows) comes straight from the raw signals, so it means
the same thing every night: **very-high** if Flathub ≥ 30,000 installs/month or
Homebrew ≥ 5,000/30 days or ≥ 1,000,000 latest-release downloads; **high** at
8,000 / 1,000 / 200,000; **medium** at 1,500 / 150 / 20,000; else **low**.

## Tasks

Each app gets 1–3 of the 19 tasks in `catalog/tasks.json`:

* a matching specific Flathub category (`RasterGraphics`, `WebBrowser`, `Game`…) is worth 3 points,
  a broad one (`Utility`, `Office`, `Education`…) 1;
* a task keyword in the name 3, in a summary (Flathub, GitHub, Homebrew, Scoop, awesome list) 2,
  in the awesome-list section title 1;
* `taskRules` in `data/overrides.json` adds keywords per task and a `require`
  pattern the app's own words must match: "YouTube Music" players are not
  "Download videos", a "programming language" is not "Learn", a genome
  browser is not "Browse the web". For `browser`, `chat` and `games` a
  specific Flathub category is enough on its own;
* the best task always counts; others need 3 points. `data/overrides.json` `tasks`
  fixes a handful by hand (OBS → screen, HandBrake → video-edit, VLC and other
  players → media rather than "record and edit audio", Minecraft launchers → games, …).

## Selection

1. Pool: passed all gates, has a task, a desktop GUI app, not excluded.
   Excluded by default: VPN/proxy clients and cryptocurrency wallets (the
   `excludeWords` pattern; legal and money risk for the target users: in some
   countries, China among them, distributing VPN and proxy clients is
   restricted, and a wallet installed by someone who doesn't understand it can
   lose real money), and
   repos younger than a year (`minAgeDays`; e.g. a family of two-month-old
   "clean-room" office/photo apps with tens of thousands of stars). An editor
   can bring one back with `include`. `exclude` lists single apps with the
   reason: background web services (Sonarr, Radarr, Jackett), firmware and
   side-loading tools, Quick Look plug-ins and audio drivers, a tool that fakes
   torrent ratios, and 3D-printer slicers beyond two (Bambu Studio, OrcaSlicer)
   so the "draw" shelf keeps room for drawing apps.
2. Best score first, an app is listed under each of its tasks that still has
   room; at most **12 per task**; about **200** apps in total.
3. A task with fewer than **3** apps takes the best remaining apps that fit it.
4. Forced: `yt-dlp/yt-dlp` as `kind: "cli"`, `card: "video-download"` (the
   client turns it into a "paste a link → download" card).
5. Each picked GitHub app is probed (3 REST calls) for its real recipes; an
   app whose guess fails drops out and the next one moves up (up to 8 rounds).

   These rules only shape simple mode's catalog. Advanced mode installs any
   GitHub project the user opens, without these filters.

## Pinned recipes

| OS | Source, in order | Accepted | Refused |
|---|---|---|---|
| Linux | GitHub release via `planCandidates` (`release-binary`, `release-web`) | AppImage (preferred), tar.gz/xz, zip; a raw binary only for a CLI (yt-dlp) | `.deb`/`.rpm`, any download without GitHub's sha256 digest |
| Windows | Scoop Extras/Main manifest; else a GitHub release | portable `.zip` (`extract` + `find-entry` with `entry` = `extract_dir/shortcut.exe`), bare `.exe` (`place-binary`); a GitHub zip/exe whose name says portable | installers (`installer`, `innosetup`, `.msi`, `#/dl.7z` renames, `.7z`), `pre_install` scripts, `post_install` scripts that move/unpack/run files, `depends`, several downloads, no sha256, no shortcut for a GUI app |
| Mac | Homebrew cask; else a GitHub release | `.dmg` (`dmg-copy`), `.zip` with the cask's `.app` (`extract` + `find-entry` with `entry` = `<Name>.app`) | `sha256 :no_check`, `.pkg`/installer/pre/postflight artifacts, deprecated casks, a dmg whose `.app` sits in a folder |

Every download step has `sha256` (and `size` when the source says it). The
Homebrew API's top-level URL is the Apple Silicon build; `platforms.mac.arch` is
`arm64` when the cask has a separate Intel URL, else `universal`.
`platforms.<os>.arch` and the per-app `refs` (Flathub id, cask, Scoop manifest)
are extra fields next to the contract's.

## Chinese text

* `summary_zh`: Flathub's `zh-Hans` summary when it really is Chinese
  (`summary_zh_source: "flathub"`, only ~60 of the 500 Flathub apps have one);
  otherwise a one-line draft from `data/zh.json` (`"draft"`).
* `name_zh`: `data/zh.json` `names` (only where a Chinese name is widely used),
  else a Chinese Flathub name, else the brand name.
* `note_zh` / `note_en`: the top 3 apps of each task, from `data/zh.json` `notes`,
  `note_source: "draft"`. Written from public descriptions only; they say what an
  app is good for, never that someone tried it.

An editor who checks a draft can set `"source": "editor"` in `data/zh.json`.

## Signing

`tools/curate/sign.js` signs the exact bytes of `catalog/curated.json` with
Ed25519 into `catalog/curated.json.sig` (base64). The private key is
`.keys/catalog-ed25519.pem` (PKCS8, mode 0600, git-ignored) or, in CI, the
secret `CATALOG_SIGNING_KEY`. On first use outside CI a key pair is made and
the public key written to `catalog/catalog-key.pub.pem`; afterwards a key that
does not match the committed public key is refused, and CI never makes a key.

### Signing keys

| Key | Private half | Public half (in the app) | Used for |
|---|---|---|---|
| main | `.keys/catalog-ed25519.pem`, and the `CATALOG_SIGNING_KEY` secret in the GitHub environment `catalog-signing` | `catalog/catalog-key.pub.pem` | every catalog |
| backup | `.keys/catalog-ed25519-backup.pem`, then **offline only** (password manager or encrypted USB); never in CI | `catalog/catalog-key-backup.pub.pem` | only when the main key is lost or leaked |

The app and the mirror accept a catalog signed by either key. Keys are read
only from the bundled catalog folder, never from a fetched copy, so a new key
reaches users only through a store update.

If the main key is lost or leaked:

1. Make a new main key pair; commit its public half as `catalog/catalog-key.pub.pem`.
2. Sign one catalog with the backup key
   (`CATALOG_SIGNING_KEY="$(cat backup.pem)" node tools/curate/sign.js`) and
   publish it, so installed stores keep getting updates in the meantime.
3. Release a store update that ships the new main public key; put the new
   private key in the `catalog-signing` environment.
4. Make a new backup key pair the same way, so there is always a spare.

A fork that publishes its own catalog makes its own key pairs and replaces
both public files.

## Verification

`node tools/curate/verify.js` installs, for the current OS, each app's pinned
recipe with `Installer.install({ facts, candidate: { recipe, pinned: true } })`
into a temporary `AAS_HOME`, takes the Installer's own smoke check (`prove`:
program present and executable for GUI apps, `--version`/`--help` for a CLI),
writes `platforms.<os>.verified = { ok, at, check, output }`, and deletes the
install. Order: the best app of every task, then the second of every task, … so
a capped run still covers every shelf. Caps: an app over 400 MB is skipped,
downloads stop at 3 GB in total, installs run on 2 CPU cores (the Installer's
`cpuCores: 2`; run the script itself under `taskset`). Afterwards the install
part and the total score are recomputed, `verification.<os>` is set to the
run's start time, and the catalog is re-signed.

A result only applies to the recipe it checked (same sha256 list); the next
build keeps it while the recipe is unchanged. A Linux build that needs a newer
glibc than the verifying computer has is counted as skipped ("this computer is
too old"), not failed: it stays unverified until a newer runner checks it.

## How to run

```sh
# full build (about 15 min cold, seconds from cache); token for GraphQL + probes
GITHUB_TOKEN="$(gh auth token)" taskset -c 14,15 node tools/curate/build.js
# with gh < 2.17 (no `gh auth token`), export the same login another way
taskset -c 14,15 node tools/curate/build.js --cache-only     # rebuild from the cache only
taskset -c 14,15 node tools/curate/build.js --no-revalidate  # same day, after editing overrides: probe only new repos
taskset -c 14,15 node tools/curate/verify.js                 # verify this OS, rescore, re-sign
taskset -c 14,15 node tools/curate/build.js --cache-only     # optional: reselect with the new install scores
node tools/curate/report.js --write --chart                  # refresh the tables below
node --test test/*.test.js
```

`build.js` flags: `--cache-only`, `--no-revalidate` (keep cached GitHub answers,
fetch only what was never fetched), `--flathub N` (500), `--max-apps N` (200),
`--per-task N` (12), `--min-per-task N` (3), `--probe-cap N` (320),
`--repology-cap N` (450), `--out FILE`, `--no-sign`, `--dry` (stop after scoring).
`verify.js` flags: `--limit N`, `--ids a,b`, `--max-mb N` (400),
`--max-total-gb N` (3), `--results FILE`, `--no-apply`, `--no-sign`, `--catalog FILE`.
The build report (stage counts, gate failures, coverage, misses) is written to
`$CURATE_CACHE/report/build-report.json`, the last verify run to
`$CURATE_CACHE/report/verify-<os>.json`.

CI (`.github/workflows/catalog.yml`, not run yet: the repo is not public):
nightly and on demand; `build` (ubuntu, Node 22, `GITHUB_TOKEN`, or
`CURATE_GITHUB_TOKEN` for a bigger API budget) → artifact; `verify` on
ubuntu/windows/macos (`--no-apply --results verify-<OS>.json`, larger caps) →
artifacts; `publish` merges them (`merge.js`), signs with `CATALOG_SIGNING_KEY`,
checks the signature, uploads `curated.json` + `.sig`, and with the `release`
input or `vars.CATALOG_RELEASE == 'true'` also to a `catalog` release.

## Results

<!-- results:start -->
Built 2026-11-19T15:42:17Z; Linux verification 2026-11-19T15:30:22Z.

### Counts at each stage

| Stage | Count | Notes |
| --- | --- | --- |
| Flathub apps read (top by installs last month) | 500 | desktop apps only |
| Homebrew casks | 7,837 | 4,235 install a .app |
| Scoop manifests (Extras + Main) | 4,193 | 2,066 have a Start-menu shortcut |
| Awesome-list entries | 1,936 | 3 lists |
| Records after the join → apps | 10,019 | from 14,466 records |
| Candidates (desktop evidence or on an awesome list) | 7,003 | flathub 500, homebrew 4,037, scoop 2,066, awesome 1,802, github 4,026 |
| Desktop GUI apps | 6,113 | Flathub, a cask .app, a Scoop shortcut, or an AppImage/dmg release |
| Passed gate 1: open-source license | 2,648 |  |
| Passed gate 2: not archived / end-of-life | 2,547 |  |
| Passed gate 3: a release within 2 years | 2,066 |  |
| Passed gate 4: at least one pinned recipe | 1,100 | GitHub-only apps not probed count by their release files |
| Eligible (has a task, not excluded) | 486 | 81 excluded, 388 repos under a year old, 624 without a task |
| **Selected** | **200** |  |

Examples of rejected candidates (first few by score):

* **license** (3,465): `portapps/discord-portable` (Flathub lists it as not free), `obsidianmd/obsidian-releases` (Flathub lists it as not free), `usebruno/bruno` (Flathub lists it as not free), `bitwarden/clients` (Flathub lists it as not free), `git-ecosystem/git-credential-manager` (no open-source license on GitHub or Flathub), `aonez/keka` (no open-source license on GitHub or Flathub)
* **archived** (101): `ethereum/mist` (the GitHub repo is archived), `lighttable/lighttable` (the GitHub repo is archived), `winauth/winauth` (the GitHub repo is archived), `chrisand1998/taskbarx` (the GitHub repo is archived), `docker-archive-public/docker.kitematic` (the GitHub repo is archived), `coatisoftware/sourcetrail` (the GitHub repo is archived)
* **release** (481): `sqlitebrowser/sqlitebrowser` (last release 2024-10-16), `openscad/openscad` (last release 2021-02-07), `enzo1982/freac` (last release 2023-03-05), `jabref/jabref` (last release 2024-07-10), `webtorrent/webtorrent-desktop` (last release 2020-08-29), `tlaplus/tlaplus` (last release 2024-08-05)
* **recipe** (966): `openmw/openmw` (no pinned recipe for any OS), `davidotek/protonup-qt` (no pinned recipe for any OS), `pqrs-org/karabiner-elements` (no pinned recipe for any OS), `itchio/itch` (no pinned recipe for any OS), `melonds-emu/melonds` (no pinned recipe for any OS), `vysp3r/protonplus` (no pinned recipe for any OS)

Left out by the VPN/proxy/crypto word filter (57): `2dust/v2rayn`, `mullvad/mullvad-browser`, `protonvpn/proton-vpn-gtk-app`, `walletwasabi/walletwasabi`, `portfolio-performance/portfolio`, `karingx/clashmi`, `clash-verge-rev/clash-verge-rev`, `sparrowwallet/sparrow`, `easytier/easytier`, `mihomo-party-org/clash-party`, `getlantern/lantern`, `bisq-network/bisq`, `chen08209/flclash`, `feather-wallet/feather`, `chia-network/chia-blockchain`, `dashpay/dash`, `throneproj/throne`, `partout-io/passepartout`, `bluewallet/bluewallet`, `greymass/anchor`, `pluralplay/flclashx`, `status-im/status-app`, `libnyanpasu/clash-nyanpasu`, `cake-tech/cake_wallet`, `blockstream/green_qt`, `windscribe/desktop-app`, `yuandevteam/onexray`, `qr243vbi/nekobox`, `bitboxswiss/bitbox-wallet-app`, `cryptoadvance/specter-desktop`, `shadowsocks/shadowsocksx-ng`, `groestlcoin/groestlcoin`, `firezone/firezone`, `mixinnetwork/flutter-app`, `cypherstack/stack_wallet`, `coinspace/coinspace`, `groestlcoin/electrum-grs`, `gui-for-cores/gui.for.clash`, `btcpayserver/btcpayserver.vault`, `juwan-hwang/zephyr`, `interceptsuite/proxybridge`, `wunderlandmedia/hotkeyclash`, `nanocurrency/nano-node`, `mysteriumnetwork/mysterium-vpn-desktop`, `planetable/planet`, `sitoi/clashbar`, `electron-cash/electron-cash`, `ethui/ethui`, `zibo-chen/subnetdesk`, `psiphon-inc/conduit`, `romabmstu/polka`, `cityofzion/neon-wallet`, `iotaledger/firefly`, `geiserx/vpn-bypass`, `psiphon-inc/psiphon-windows`, `steiale/lockplus`, `k33ssa/vafa`.

Left out by an editor (`exclude` in data/overrides.json, 24):

* `prusa3d/prusaslicer`: simple mode keeps two 3D-printer slicers (Bambu Studio, OrcaSlicer) so the draw shelf has room for drawing apps
* `ultimaker/cura`: simple mode keeps two 3D-printer slicers (Bambu Studio, OrcaSlicer) so the draw shelf has room for drawing apps
* `sonarr/sonarr`: a background web service for automated torrent/usenet downloads, not a desktop app
* `zacharee/bifrost`: downloads phone firmware, not videos; for advanced users
* `governikus/ausweisapp`: works only with German ID cards and residence permits
* `longsoft/uefitool`: a firmware editor; a wrong edit can stop a computer from starting
* `sbarex/qlmarkdown`: a Finder Quick Look plug-in, not an app you open
* `lidarr/lidarr`: a background web service for automated torrent/usenet downloads, not a desktop app
* `marginal/quicklookvideo`: a Finder Quick Look plug-in, not an app you open
* `radarr/radarr`: a background web service for automated torrent/usenet downloads, not a desktop app
* `crealityofficial/crealityprint`: simple mode keeps two 3D-printer slicers (Bambu Studio, OrcaSlicer) so the draw shelf has room for drawing apps
* `erlang/otp`: a programming language runtime, not an app
* `jackett/jackett`: a background web service for torrent trackers, not a desktop app
* `yerongai/office-tool`: deploys and activates Microsoft Office; not an open-source office app
* `nikolayit/ratiomaster.net`: fakes upload/download numbers reported to BitTorrent trackers
* `deemru/chromium-gost`: a Chromium build for Russian GOST cryptography; niche
* `briankendall/proxy-audio-device`: a system audio driver, not an app you open
* `donutbrowser/donutbrowser`: an anti-detect (fingerprint-spoofing) browser
* `mzying2001/cefflashbrowser`: runs Adobe Flash, which no longer gets security fixes
* `bahattinkoc/ipaverse`: side-loads and re-signs iOS apps
* `lincnil/pia`: a web front end deployed on a server, not a desktop app
* `alexanderpro/windowtextextractor`: reveals text hidden behind password fields
* `ots-downloader/onthespot`: rips music from paid streaming services
* `runtime-org/runtime`: a browser-automation agent for developers, not an office app

### Apps per task

| Task | 中文 | Apps | Linux | Windows | Mac |
| --- | --- | --- | --- | --- | --- |
| `photo` Edit photos | 修图 | 12 | 8 | 6 | 12 |
| `draw` Draw and design | 画画和设计 | 12 | 8 | 5 | 12 |
| `video-edit` Edit videos | 剪视频 | 12 | 8 | 4 | 10 |
| `video-download` Download videos | 下载视频 | 10 | 6 | 10 | 9 |
| `media` Watch and listen | 看视频听音乐 | 12 | 6 | 5 | 10 |
| `audio` Record and edit audio | 录音和剪音频 | 12 | 8 | 4 | 10 |
| `screen` Screenshots and screen recording | 截图和录屏 | 11 | 7 | 5 | 9 |
| `office` Office documents | 办公文档 | 10 | 6 | 4 | 8 |
| `pdf` PDF tools | PDF 工具 | 12 | 9 | 7 | 8 |
| `notes` Take notes | 记笔记 | 12 | 12 | 8 | 12 |
| `passwords` Manage passwords | 管理密码 | 6 | 5 | 4 | 6 |
| `archive` Zip and unzip | 压缩和解压 | 2 | 1 | 1 | 2 |
| `files` Share and sync files | 传文件和同步 | 12 | 8 | 7 | 11 |
| `browser` Browse the web | 上网 | 12 | 5 | 5 | 10 |
| `chat` Chat and meet | 聊天和开会 | 12 | 8 | 4 | 11 |
| `study` Learn | 学习 | 10 | 4 | 2 | 10 |
| `games` Play games | 玩游戏 | 12 | 11 | 10 | 10 |
| `system` Computer tools | 电脑工具 | 12 | 9 | 11 | 10 |
| `code` Write code | 写代码 | 12 | 8 | 10 | 11 |

![Apps per task](curation/apps-per-task.png)

### Top 3 per task

| Task | # | App | Score | Usage | OS (✓ verified, ✗ failed) |
| --- | --- | --- | --- | --- | --- |
| `photo` | 1 | darktable (`darktable-org/darktable`) | 0.944 | very-high | L✓ M |
|  | 2 | RawTherapee (`rawtherapee/rawtherapee`) | 0.862 | medium | L✓ W M |
|  | 3 | Pinta (`pintaproject/pinta`) | 0.779 | high | M |
| `draw` | 1 | KiCad (`kicad/kicad-source-mirror`) | 0.864 | very-high | L M |
|  | 2 | FreeCAD (`freecad/freecad`) | 0.863 | very-high | L M |
|  | 3 | draw.io (`jgraph/drawio-desktop`) | 0.849 | very-high | L W M |
| `video-edit` | 1 | Shotcut (`mltframework/shotcut`) | 0.922 | high | L✓ W M |
|  | 2 | HandBrake (`handbrake/handbrake`) | 0.855 | very-high | W M |
|  | 3 | OpenShot Video Editor (`openshot/openshot-qt`) | 0.818 | medium | L M |
| `video-download` | 1 | yt-dlp (`yt-dlp/yt-dlp`) | 0.822 | very-high | L✓ W M |
|  | 2 | Media Downloader (`mhogomchungu/media-downloader`) | 0.714 | medium | W M |
|  | 3 | ytDownloader (`aandrew-me/ytdownloader`) | 0.708 | high | L W M |
| `media` | 1 | Feishin (`jeffvli/feishin`) | 0.841 | high | L✓ W M |
|  | 2 | mpv (`mpv-player/mpv`) | 0.797 | high | W M |
|  | 3 | Jellyfin Server (`jellyfin/jellyfin`) | 0.762 | high | M |
| `audio` | 1 | Audacity (`audacity/audacity`) | 0.966 | high | L✓ W M |
|  | 2 | MuseScore (`musescore/musescore`) | 0.905 | medium | L✓ M |
|  | 3 | Flacon (`flacon/flacon`) | 0.730 | low | L✓ M |
| `screen` | 1 | OBS Studio (`obsproject/obs-studio`) | 0.880 | very-high | W M |
|  | 2 | Flameshot (`flameshot-org/flameshot`) | 0.828 | high | L✗ W M |
|  | 3 | ShareX (`sharex/sharex`) | 0.670 | high | W |
| `office` | 1 | ONLYOFFICE Desktop Editors (`onlyoffice/desktopeditors`) | 0.850 | very-high | L W M |
|  | 2 | TeXstudio (`texstudio-org/texstudio`) | 0.833 | medium | L✓ W M |
|  | 3 | LibreOffice (`app/libreoffice`) | 0.738 | very-high | M |
| `pdf` | 1 | Xournal++ (`xournalpp/xournalpp`) | 0.890 | high | L✓ W M |
|  | 2 | calibre (`kovidgoyal/calibre`) | 0.874 | high | M |
|  | 3 | PDFsam Basic (`torakiki/pdfsam`) | 0.848 | high | L✓ W M |
| `notes` | 1 | Joplin (`laurent22/joplin`) | 0.904 | high | L✓ W M |
|  | 2 | Logseq (`logseq/logseq`) | 0.814 | very-high | L W M |
|  | 3 | MarkText (`marktext/marktext`) | 0.787 | high | L W M |
| `passwords` | 1 | KeePassXC (`keepassxreboot/keepassxc`) | 0.892 | very-high | L W M |
|  | 2 | Ente Auth (`ente/ente`) | 0.723 | medium | L✓ W M |
|  | 3 | Rowel (`fwdai/rowel`) | 0.674 | low | L✓ W M |
| `archive` | 1 | PeaZip (`peazip/peazip`) | 0.890 | very-high | L✓ W M |
|  | 2 | MacPacker (`sarensw/macpacker`) | 0.603 | high | M |
| `files` | 1 | qBittorrent (`qbittorrent/qbittorrent`) | 0.914 | very-high | L✓ M |
|  | 2 | LocalSend (`localsend/localsend`) | 0.880 | very-high | L✓ W M |
|  | 3 | Transmission (`transmission/transmission`) | 0.848 | high | M |
| `browser` | 1 | Brave (`brave/brave-browser`) | 0.925 | very-high | L✓ W M |
|  | 2 | Zen (`zen-browser/desktop`) | 0.841 | very-high | L✓ M |
|  | 3 | Firefox (`app/firefox`) | 0.739 | very-high | M |
| `chat` | 1 | Vesktop (`vencord/vesktop`) | 0.868 | very-high | L✓ W M |
|  | 2 | Signal Desktop (`signalapp/signal-desktop`) | 0.784 | high | M |
|  | 3 | Ferdium (`ferdium/ferdium-app`) | 0.783 | very-high | L W M |
| `study` | 1 | Anki (`ankitects/anki`) | 0.919 | high | L✓ M |
|  | 2 | Stellarium (`stellarium/stellarium`) | 0.857 | high | L M |
|  | 3 | QGIS Desktop (`qgis/qgis`) | 0.800 | medium | M |
| `games` | 1 | Godot Engine (`godotengine/godot`) | 0.958 | very-high | L✓ W M |
|  | 2 | Moonlight (`moonlight-stream/moonlight-qt`) | 0.936 | very-high | L✓ W M |
|  | 3 | PPSSPP (`hrydgard/ppsspp`) | 0.836 | very-high | L W M |
| `system` | 1 | RustDesk (`rustdesk/rustdesk`) | 0.910 | very-high | L✓ W M |
|  | 2 | Raspberry Pi Imager (`raspberrypi/rpi-imager`) | 0.906 | high | L✓ M |
|  | 3 | PeaZip (`peazip/peazip`) | 0.890 | very-high | L✓ W M |
| `code` | 1 | VSCodium (`vscodium/vscodium`) | 0.927 | high | L✓ W M |
|  | 2 | DBeaver Community (`dbeaver/dbeaver`) | 0.925 | very-high | L✓ W M |
|  | 3 | Arduino IDE v2 (`arduino/arduino-ide`) | 0.826 | high | L W M |

### Recipe coverage per OS

| OS | Apps with a pinned recipe | By source | Most common reasons for no recipe |
| --- | --- | --- | --- |
| Linux | 134 of 200 | github-release 134 | no Linux build in recent releases (41); not on GitHub (Linux recipes come from GitHub releases) (11); OBS-Studio-33.0.1-Ubuntu-26.04-x86_64.deb is not an AppImage, tarball or zip (1) |
| Windows | 109 of 200 | github-release 56, scoop 53 | no portable Windows build (77); scoop: has a pre_install script (4); scoop: renamed download (#/dl.7z) (3) |
| Mac | 176 of 200 | homebrew 117, github-release 59 | no Mac build (23); asset has no sha256 on GitHub (1) |

72 apps have recipes for all three OSes.

### Linux verification

| Result | Apps |
| --- | --- |
| ok (installed, program found and executable) | 29 |
| failed | 1 |
| skipped: this computer is too old: This build needs GLIBC_2.38, newer than this computer has | 1 |
| skipped: download N MB > 400 MB cap | 6 |
| skipped: total cap 3 GB reached | 97 |

Run 2026-11-19T15:30:22Z → 2026-11-19T15:41:56Z, 3.00 GB downloaded, 2 CPU cores.

Failed installs:

| App | Check | Output |
| --- | --- | --- |
| `flameshot-org/flameshot` | install | The download contains no program for this computer |

<!-- results:end -->

## Known limits

* Windows coverage is the weak spot. Most Scoop manifests for big apps unpack an
  installer (`#/dl.7z`, `.7z`, `.msi`) or run a `pre_install` script, which the
  rules refuse. Many of those scripts only write a settings file (ShareX's
  `PersonalPath.cfg`, Rufus's `rufus.ini`); the build report counts them
  (`has a pre_install script (config files only)`), so allowing that one kind
  is a measured decision for later.
* Linux recipes come only from GitHub releases, so Flathub-only apps (most of
  GNOME and KDE) have none, and apps hosted elsewhere (Krita, GIMP, Inkscape,
  LibreOffice, VLC) get Mac (and sometimes Windows) only.
* Scoop and Homebrew carry no release dates, so an app known only there fails
  the release gate.
* Repology is looked up by guessed project names (repo name, Scoop/cask token,
  name slug); a wrong guess gives 0, never a wrong high number.
* Task mapping is keyword based; `data/overrides.json` `tasks` is the place to fix a misfiled app.
* "Zip and unzip" has only 2 apps (PeaZip, MacPacker). 7-Zip, NanaZip and Keka
  fail the license gate because GitHub reports no SPDX license for their repos
  (7-Zip is LGPL with an unRAR clause; NanaZip MIT plus 7-Zip code), and their
  Windows builds are installers or MSIX anyway. A license override in
  `data/overrides.json` would be an editor's call.
* Scoop publishes no install numbers, so Windows usage shows only through
  GitHub release download counts; a Windows-only app hosted elsewhere scores
  low on usage.
