# Releasing Awesome App Store

How the store is built for Windows, macOS and Linux, how it updates itself, and what has to be bought and set up before real users get it.

Short version: push a version tag, GitHub Actions builds all three systems into a **draft** release, you check it and press **Publish release**. Installed copies find the new version within six hours and install it when the user quits the store. Without code-signing certificates everything still builds, but Windows shows a SmartScreen warning and macOS blocks the app.

## What gets built

| System | Files on the release | Updates itself? | Signing |
|---|---|---|---|
| Windows 10/11, x64 | `AwesomeAppStore-Setup-<version>-x64.exe` (+ `.blockmap`, `latest.yml`) | Yes | Optional: Azure Trusted Signing or a certificate |
| macOS, Apple Silicon and Intel | `AwesomeAppStore-<version>-mac-arm64.dmg` / `-x64.dmg` for people, `…-mac-<arch>.zip` + `latest-mac.yml` for updates | Yes, **only when signed** | Developer ID certificate + notarization |
| Linux, x86_64 | `AwesomeAppStore-<version>-x86_64.AppImage` (+ `latest-linux.yml`), `awesome-app-store_<version>_amd64.deb` | AppImage yes, .deb no | None |

The `latest*.yml` files are the update feed. Never delete them from a published release.

**Windows installer** (`build.nsis` in package.json): one click, no questions. It installs for the current user only, into `%LOCALAPPDATA%\Programs\awesome-app-store`, and never asks for administrator rights (`perMachine: false`, `allowElevation: false`). It adds Start-menu and desktop shortcuts, then opens the store. Its language follows the Windows display language: Simplified Chinese or English, and English for any other language. Uninstalling (Settings → Apps) removes the store. It leaves the user's data and the apps the store installed (`%LOCALAPPDATA%\AwesomeAppStore`) in place.

**macOS**: hardened runtime with the entitlements in `build/entitlements.mac.plist`:
- `allow-jit`: Electron's JavaScript engine needs it.
- `automation.apple-events`: lets "Open in Terminal" drive Terminal.app.

Programs that the store downloads run as their own processes, so they need no extra entitlements.

**Icons**: electron-builder makes the `.ico` and `.icns` files from `build/icon.png` (512 px) during the build, so the repo has no separate icon files. A 1024 px PNG would give a sharper icon on Retina screens.

## Cutting a release

1. Make sure `main` is in the state you want to ship and `npm test` passes.
2. Bump the version and tag it:
   ```bash
   npm version 0.2.0          # edits package.json + package-lock.json, commits, tags v0.2.0
   git push && git push origin v0.2.0
   ```
   The workflow stops if the tag doesn't match the version in package.json.
3. Wait for **Actions → Release** to finish (about 15–30 minutes). It creates the draft release once, then builds Windows, macOS and Linux in parallel, and each build uploads its files to the draft.
4. Open the draft under **Releases** and check that it has all the files listed above. Download the installer for your system and try it. Edit the release notes.
   **Linux first (decided 2026-12-01):** until Windows and macOS builds are signed and have run on a real machine, delete their files from the draft (`.exe`, `.dmg`, `.zip`, `.blockmap`, `latest.yml`, `latest-mac.yml`), or keep them and write "Windows/macOS: preview, unsigned, not tested on real machines" at the top of the notes.
5. Press **Publish release**. Installed copies ignore drafts, so nobody gets the update until you publish.

Rules:
- Never replace the files of a published release. Fix a problem by releasing a new version.
- Don't mark a release as pre-release unless you mean it: the store only follows normal releases.

**Test build without a release**: Actions → Release → Run workflow. You get the installers as downloadable artifacts on the run page (kept 14 days). Nothing is published.

**Local builds**:
- `npm run dist` builds the Linux AppImage and .deb.
- `npm run dist:win` builds the Windows installer, on Linux through wine (see "What was tested" below).
- `npm run dist:mac` only works on a Mac.

None of these publish anything.

## One-time setup: what you need to create and pay for

### 1. The GitHub repository (free)

- Create **github.com/gary1381/awesome-app-store** and push the code. It must be **public**: installed copies download updates from its releases without logging in. (The owner and repo name are set in `build.publish` in package.json. Every installed copy keeps checking that address, so choose it before the first public release.)
- Workflow permissions: the workflow asks for `contents: write` itself. If uploads fail with HTTP 403, set Settings → Actions → General → Workflow permissions to **Read and write**.
- Add the secrets below under Settings → Secrets and variables → Actions. All of them are optional. Each signing step turns on only when its secrets are set.

### 2. Windows code signing (strongly recommended, paid)

**Why it matters.** Windows SmartScreen shows "Windows protected your PC" with "Unknown publisher" for an unsigned installer. People have to click "More info → Run anyway", and most non-technical users stop there. Antivirus programs are also more likely to flag unsigned installers. Signing puts your name on the installer.

A new certificate still starts with little SmartScreen reputation, so some warnings can remain until enough people have downloaded signed files. Microsoft has said that EV certificates no longer skip this. Check Microsoft's current SmartScreen documentation before you pay extra for EV.

Options (check current prices and eligibility yourself, they change):

| Option | What it is | Works with this workflow |
|---|---|---|
| **Azure Trusted Signing** (Microsoft) | Microsoft holds the key and you pay monthly. Identity checks take a few days. Eligibility depends on your country and on signing up as an individual or a company, so check whether you can use it from where you are. | Yes: set the `AZURE_*` secrets |
| **OV or EV certificate** from a certificate authority (DigiCert, Sectigo, GlobalSign, SSL.com, Certum, or a local CA) | Since June 2023 the private key must stay on a hardware token or in the CA's cloud signing service, so new certificates usually don't come as a `.pfx` file. | `.pfx` file: yes (`WIN_CSC_LINK`). Cloud signing (e.g. SSL.com eSigner, DigiCert KeyLocker) needs a small custom sign script (`build.win.signtoolOptions.sign`), not written yet. A hardware token needs your own Windows build machine. |

Keep the same publisher name for every release. On Windows the updater only accepts a new installer signed by the same publisher as the installed copy. Going from unsigned to signed is fine. Switching to a certificate with a different name breaks updates for existing installs.

### 3. Apple Developer Program (required for macOS, paid yearly)

Without it the Mac build is only ad-hoc signed. macOS refuses to open it ("can't be opened because Apple cannot check it"), users have to find System Settings → Privacy & Security → Open Anyway, and it **cannot update itself**. For non-technical users this isn't shippable.

1. Join the Apple Developer Program (check the current price). An individual membership is enough. A company membership needs a D-U-N-S number.
2. Create a **Developer ID Application** certificate (Xcode → Settings → Accounts → Manage Certificates, or developer.apple.com → Certificates). Export it from Keychain Access as a `.p12` file with a password.
3. `base64 -i DeveloperID.p12 | pbcopy`, then save that text as secret `MAC_CSC_LINK` and the password as `MAC_CSC_KEY_PASSWORD`.
4. For notarization, choose one:
   - **Apple ID**: create an app-specific password at appleid.apple.com (Sign-In and Security). Save `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` (10 characters, under developer.apple.com → Membership).
   - **App Store Connect API key**: Users and Access → Integrations → Keys. Save the text of the `.p8` file as `APPLE_API_KEY_P8`, plus `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`.

### 4. All secrets the workflow reads

| Secret | Used for |
|---|---|
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | Windows, Azure Trusted Signing: an app registration that has the signer role on the certificate profile |
| `AZURE_SIGN_ENDPOINT` | e.g. `https://eus.codesigning.azure.net` (depends on the region of your signing account) |
| `AZURE_SIGN_ACCOUNT`, `AZURE_SIGN_PROFILE` | Trusted Signing account name and certificate profile name |
| `AZURE_SIGN_PUBLISHER` | The certificate's subject name (CN). This is what users see as the publisher |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Windows, alternative: base64 of a `.pfx` file and its password (used only when the Azure secrets aren't set) |
| `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` | macOS signing: base64 of the Developer ID Application `.p12` and its password |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | macOS notarization with an Apple ID |
| `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | macOS notarization with an API key (takes precedence over the Apple ID) |
| `GITHUB_TOKEN` | Built in, nothing to add. Creates the draft release and uploads files |

Secrets are only given to the build step, not to `npm ci`, so dependency install scripts never see them. On Windows and macOS, `npm test` doesn't block the release yet: a failure there shows as a warning, because the tests have only been run on Linux so far. Once they pass on those systems, remove `continue-on-error` in the workflow.

### 5. China (store downloads not mirrored yet)

Downloads of the **apps** the store installs can already go through a mirror (`tools/mirror/`, Settings → Download mirrors). The store's **own** installer and updates are not mirrored yet.

Many users in mainland China find GitHub downloads slow or blocked. Both the first download and every self-update come from GitHub Releases. The fix is a mirror: copy each release's files, including the `latest*.yml` files, to object storage or a CDN that works in China. Then put a `{ "provider": "generic", "url": "https://<mirror>/releases/" }` entry **first** in `build.publish`, because the updater follows the first entry. This needs an account with a cloud provider. You can test it today without rebuilding by starting the store with `AAS_UPDATE_URL=https://<mirror>/releases/`.

## How self-update works (for the UI and other agents)

Code: `src/main/updater.js`, started from `src/main/main.js` (electron-updater 6.8.11).

- **When it runs**: only in a packaged build: the Windows install, the macOS app, or the Linux AppImage. It never runs under `npm start`, in screenshot mode (`AAS_SHOT`), from the .deb, or when `AAS_NO_UPDATE=1` is set.
- **Schedule**: the first check is about 20 seconds after start, then one every 6 hours. A found update downloads in the background (Windows uses the `.blockmap` to fetch only the changed parts). It installs when the user quits the store, or right away through `quitAndInstall`.
- **Failures stay quiet**: these are written to the log and nothing is shown:
  - being offline,
  - GitHub being unreachable or rate-limited,
  - the repository not existing yet, or having no published release,
  - an unsigned Mac build, which can never update itself.

  Real failures (a corrupted download, a wrong signature) are sent to the UI once per distinct message per session.

### Events

They arrive on the existing `'aas:event'` channel (`window.aas.onEvent(fn)`), next to the engine's `job` and `run` events:

```js
{ channel: 'update', type: 'available',  version: '0.2.0' }                 // found; downloading in the background
{ channel: 'update', type: 'downloaded', version: '0.2.0' }                 // ready; installs on quit, or now via quitAndInstall
{ channel: 'update', type: 'error', version: '0.2.0', message: 'sha512 checksum mismatch, …' }  // version may be undefined
```

### Native methods

Call them as `window.aas.native(name)`. None of them throw when updates are off.

| Method | Returns |
|---|---|
| `checkForUpdates()` | `{ ok: true, enabled: true, current, available, version, downloaded }`, or `{ ok: false, enabled: false, reason }` when updates are off, or `{ ok: false, enabled: true, error, quiet }` when the check failed (`quiet: true` = offline / no release) |
| `updateStatus()` | `{ enabled, reason, current, available, downloaded, lastCheck, lastError }`. No network. Use it after a page reload to bring back a "ready to install" banner |
| `quitAndInstall()` | `true` if the store is restarting into the downloaded version, `false` if nothing has been downloaded. It stops running apps first. On Windows the installer runs silently and reopens the store |

Suggested banner after `downloaded`: "新版本 0.2.0 已准备好，重启即可更新 / Version 0.2.0 is ready. Restart to update.", with a button that calls `quitAndInstall`. Show nothing for `available`, or only a quiet "downloading" hint.

**Log file**: `updater.log` in the app's log folder:
- Windows: `%APPDATA%\Awesome App Store\logs`
- macOS: `~/Library/Logs/Awesome App Store`
- Linux: `~/.config/Awesome App Store/logs`

electron-updater writes "error" lines there even for normal cases such as "no release yet". The store's own line right after says `no update this time` for those.

**Testing with your own feed**: `AAS_UPDATE_URL=http://host/path/` makes a packaged build read `latest*.yml` and the installers from that address instead of GitHub.

## What was tested and what wasn't (2026-11-19)

Tested on Linux:
- `npm test` passes. `node --check` passes on `src/main/main.js` and `src/main/updater.js`.
- `src/main/updater.js` running inside Electron 45 with the real electron-updater, using a test harness with no window (the real store wasn't started):
  - not packaged, and screenshot mode: updates off, nothing sent;
  - unreachable host, and the real GitHub feed for the not-yet-created repo (HTTP 404): logged only, no event;
  - local feed offering 9.9.9: `available`, then `downloaded`; `quitAndInstall()` ran the clean-up and then the installer step (silent, reopen);
  - corrupted download (sha512 mismatch): one `error` event.
- Icon conversion: electron-builder made `.ico` and `.icns` from the 512 px PNG.
- The workflow's build step, dry-run on Linux with a stand-in `npx`, for each system and each combination of secrets: picks the right signing mode, and unsigned builds warn.
- Windows installer built on Linux with wine: see the build note below.
- Linux AppImage and .deb build with the new config.

Not tested:
- Installing, running or updating on real Windows: SmartScreen, the Chinese installer text, shortcuts, the uninstaller.
- Anything on macOS: build, signing, notarization, dmg, self-update.
- The GitHub workflow on real runners (the repo doesn't exist yet), creating the draft release and uploading.
- Azure Trusted Signing and certificate signing.
- A real AppImage replacing itself (the harness used a stand-in file).
- The update banner in the store window (renderer work, not done here).

**Build note (Windows on Linux)**: `taskset -c 14,15 npx electron-builder --win nsis --x64` produced `dist/AwesomeAppStore-Setup-0.1.0-x64.exe` (121,905,768 bytes, unsigned), plus its `.blockmap` and `latest.yml`, in about 8 minutes on 2 cores. The generated NSIS script contains both English and SimpChinese.

The first attempt failed. electron-builder runs the installer once under wine to produce the uninstaller, and gives that step 120 seconds. On a machine without a wine prefix, the first run spends that time creating `~/.wine` (about 1 GB) and fails with `wine process failed ERR_ELECTRON_BUILDER_CANNOT_EXECUTE` (exit code null). Run `wineboot --init` once first, or simply run the build again. CI builds Windows on a real Windows runner and doesn't need wine.
