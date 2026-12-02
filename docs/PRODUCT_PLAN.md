# Product plan: an app store anyone can use

Status on 2026-11-19. The goal: someone who doesn't know what GitHub is opens the store, says what they want to do ("把 PDF 转成 Word"), and gets a good, free, open-source app that installs with one click and opens.

This page lists what is built, how well it is tested, and what needs a decision or a purchase from the maintainer. Details live in the linked docs.

## 1. Two modes

| | Simple mode (default) | Advanced mode |
|---|---|---|
| For | anyone | people who know GitHub |
| Apps | 200 apps from the signed curated catalog, chosen by usage, maturity and maintenance, each with a pinned, checksummed recipe per OS | any GitHub project; the store works out how to install it |
| Words | Chinese or English; tasks ("我想…"), "很多人在用" instead of stars | repos, releases, stars |
| Command-line tools | hidden, except as task cards (yt-dlp → "下载视频": paste a link, pick a folder) | CLI Studio |
| Switch | Settings → Mode | Settings → Mode |

Screenshots with the real catalog (on an empty test home, so nothing is installed yet):

| First run: pick tasks | First run: one pick per task | Home |
|---|---|---|
| ![](screenshots/09-simple-welcome-zh.png) | ![](screenshots/09b-simple-welcome-picks-zh.png) | ![](screenshots/06-simple-home-zh.png) |
| **App page** | **"我想把 PDF 转成 Word"** | **"下载视频" task card** |
| ![](screenshots/07-simple-app-zh.png) | ![](screenshots/08-simple-ask-zh.png) | ![](screenshots/11-simple-video-card-zh.png) |
| **A task page (English)** | **My apps** (test catalog) | |
| ![](screenshots/12-simple-task-en.png) | ![](screenshots/10-simple-mine-en.png) | |

## 2. Finding the good apps

Stars show that an app is famous, not that it is good. The pipeline in `tools/curate/` ([CURATION.md](CURATION.md)) combines signals that other people have already filtered, and then checks that the install really works.

**Score** = usage 30% + maturity 20% + maintenance 20% + friendliness 15% + install 15%.

| Part | Signals |
|---|---|
| usage | Flathub installs last month, Homebrew installs in 30 days, GitHub release downloads |
| maturity | how many Linux distributions package it (Repology), project age |
| maintenance | last release, last push; archived = 0 |
| friendliness | has a window, works on several OSes, screenshots, Chinese text |
| install | 1 verified, 0.5 pinned but not verified yet, 0 failed |

**Hard gates**, in order: open-source license → not archived → a release within 2 years → a pinned recipe that has not failed.

| Stage | Apps |
|---|---|
| Joined from Flathub (500), Homebrew (7,837), Scoop (4,193), awesome lists (1,936) | 10,019 |
| Desktop GUI apps | 6,113 |
| … with an open-source license | 2,648 |
| … not archived | 2,547 |
| … released in the last 2 years | 2,066 |
| … with a pinned recipe | 1,100 |
| … eligible after editor exclusions and "repo under a year old" | 486 |
| **Selected (top per task)** | **200** |

| OS | Apps with a recipe | From | Install checked |
|---|---|---|---|
| Linux | 135 | GitHub releases 134, LibreOffice already on the computer 1 | 30 ok, 1 failed (Flameshot), 104 not checked yet (time cap) |
| Windows | 110 | Scoop 53, GitHub 56, LibreOffice already on the computer 1 | not yet (nightly CI) |
| Mac | 176 | Homebrew 117, GitHub 59 | not yet (nightly CI) |

72 apps have recipes for all three. On each OS, simple mode hides an app whose install check failed. An app not checked yet shows a "还没在 … 上验证" badge.

**The catalog is signed (Ed25519).** The app ignores a catalog whose signature fails, so a mirror or CDN cannot change it. The private key is `.keys/catalog-ed25519.pem` (git-ignored); CI reads it from the `CATALOG_SIGNING_KEY` secret.

## 3. What is built

| Area | What the user gets | Where | Tested |
|---|---|---|---|
| Simple mode UI | home with task grid and ask box, task pages, app pages, My apps, settings; zh/en | `src/renderer/simple.js`, `i18n.js` | browser, desktop and phone width, both languages |
| "说说你想做的事" | matches words to the 19 tasks and to apps, offline | `matchQuery` in `src/engine/curated.js` | `test/simple.test.js` |
| First run | pick what you use the computer for, get one suggestion per task, install them | `viewWelcome` | real install of KeePassXC on an empty home |
| One-click install | pinned recipe with sha256. If it fails and the app is on GitHub, the store tries other ways on its own ("换一种方式再试") | `installCurated` | tests + real installs |
| Plain errors | network, disk full, checksum, busy, permission, no version for this computer, each with a next step | `errorCode`, `err.*` strings | tests |
| Problem report | one click copies a report with home paths, tokens and emails removed; nothing is sent | `report` | tests |
| Update all, rollback, uninstall | a failed update keeps the old version; uninstall removes the app's folder | `updateAll`, installer `.prev` | tests |
| Ratings | after 7 days: "好用吗？" 👍 / 👎 / later | `rate` | tests (stored locally only) |
| Video download card | paste a link and choose a folder; installs yt-dlp if needed and shows progress | `videoCard` | UI checked; no real video downloaded |
| Download mirror | Settings → Download mirrors. A mirror is used only for files with a known sha256 and falls back to the original host | `tools/mirror/` ([README](../tools/mirror/README.md)) | tests + real 41 MB fetch from GitHub |
| Schools and companies | export the installed apps as a list, install a list on other computers | `exportList`, `installList` | tests |
| Windows/Mac/Linux builds | one-click per-user Windows installer, Mac dmg/zip (Intel + Apple Silicon), AppImage/deb | `package.json`, [RELEASE.md](RELEASE.md) | Windows installer built on Linux; not run on Windows/Mac |
| Store self-update | background download, "现在重启" bar | `src/main/updater.js` | windowless test harness with a test feed |
| Nightly catalog | build → verify on Linux, Windows and Mac → merge → sign → publish | `.github/workflows/catalog.yml` | not run yet (needs the public repo) |

## 4. What needs the maintainer

None of these can be done in code: each needs the project's accounts, money, or a decision. Item 1 is planned in [OPEN_SOURCE_PLAN.md](OPEN_SOURCE_PLAN.md).

| # | Item | Why | Blocks |
|---|---|---|---|
| 1 | **Public GitHub repo** `gary1381/awesome-app-store`, plus secrets (`CATALOG_SIGNING_KEY` = the content of `.keys/catalog-ed25519.pem`, and the signing secrets below) | the release workflow and the nightly catalog run there; the store updates itself from its Releases | releases, self-update, nightly verification on Windows/Mac |
| 2 | **Windows code signing**: Azure Trusted Signing (check eligibility from China) or an OV/EV certificate | without it, SmartScreen warns "unknown publisher", and non-technical users stop there | a Windows launch |
| 3 | **Apple Developer Program**: Developer ID certificate plus notarization login | without it, macOS blocks the app, and it cannot update itself | a Mac launch |
| 4 | **Server or CDN that works in China** for the catalog, the mirror, and the store's own installer/updates | GitHub is slow or blocked for many users there | a China launch |
| 5 | **VirusTotal API key** | the catalog has a `scan` field per app, empty today; the plan is to scan every pinned file before it is published | the "virus scanned" promise |
| 6 | **Human editors** for the Chinese text | 190 of 200 Chinese summaries and all 56 "推荐理由" notes are AI drafts (marked "推荐语由 AI 起草，编辑审核中" in the app) | dropping the "draft" label |
| 7 | **AI assistant: on or off?** | the ask box is offline keyword matching today. A model would understand more ("我想给视频加字幕"), but each question would leave the computer and cost money per query | a smarter ask box |
| 8 | **Where reports and ratings go** | today they stay on the computer, and the report is copied to the clipboard. Sending them needs a server and a privacy notice | learning which apps fail or disappoint |

## 5. Phases

| Phase | Item | Status |
|---|---|---|
| **MVP** | simple mode default, advanced mode one switch away | done |
| | 150–200 curated GUI apps with pinned recipes | done: 200 (Linux 135, Windows 110, Mac 176) |
| | Windows build, signing, auto-update; Mac notarization | built and wired; needs items 1–3 |
| | nightly install verification on 3 OSes | workflow written; needs item 1 |
| | download mirror with sha256 | done; hosting needs item 4 |
| **2** | score from usage, maturity, maintenance, friendliness, install | done |
| | ratings, task cards, first-run picks | done (ratings local) |
| | AI assistant | offline matcher done; model needs item 7 |
| **3** | community recipes (people add apps through pull requests to `overrides.json`) | the file format exists; no review flow yet |
| | batch deploy for schools and companies | export/import of app lists done; no admin console |
| **Phones** (decided 2026-11-21) | Android: a separate small app that reads a signed catalog of Android APKs and hands each one to the system installer, which asks the user to confirm every install and update (like Obtainium) | not started |
| | iPhone: no installer (iOS lets no app download and run programs); at most a list of recommendations that opens the App Store | not started |
| | the desktop store stays on Electron; a different framework (Tauri, Flutter) would not change these phone rules | decided |

## 6. Known gaps

- **Archive shelf has 2 apps.** 7-Zip, NanaZip and Keka fail the license gate because GitHub reports no SPDX license; an editor override can add them.
- **No Windows recipe for Krita, GIMP, Inkscape or VLC.** Scoop ships them as installers or `.7z`, and the store refuses both. Adding `.7z` extraction would bring several back.
- **Windows-only apps score lower on usage**, because Scoop publishes no install counts.
- **Some new Linux builds need a newer glibc than older systems have** (KeePassXC 2.8.0 on Ubuntu 22.04). Verification then tries older releases and keeps the newest one that works (`heldBack`, here 2.7.12). The catch: users with newer systems also get the older release until the nightly run on a newer machine passes.
- **Nothing has run on a real Windows or Mac yet**, including tests, installs, signing and notarization.
- Separate work in progress in another session: AI agents using the installed apps ([AGENT_INTERFACES.md](AGENT_INTERFACES.md)).

## 7. Try it

To rebuild the catalog, see [CURATION.md → How to run](CURATION.md#how-to-run). It needs a GitHub token and takes about 15 minutes when nothing is cached.

```bash
npm start                                   # desktop app, simple mode
AAS_TOKEN=dev node src/server.js            # the same UI in a browser
npm test                                    # all tests
node tools/mirror/server.js --catalog catalog --cache /tmp/aas-mirror --port 8080
```
