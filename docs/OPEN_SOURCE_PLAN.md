# Open-source plan

Status on 2026-12-03: phases A and B are done; C1 (first CI on three systems) and C2 (first signed catalog) passed; `v0.1.0` is published as a **Linux-only prerelease** (C3, C4): https://github.com/gary1381/awesome-app-store/releases/tag/v0.1.0. The repo is public at https://github.com/gary1381/awesome-app-store. Next: phase D when Gary wants it.

The goal: publish the code, the catalog pipeline and the signed catalog on GitHub, and let other people report problems, suggest apps and send fixes, while keeping the signing key and the release process safe.

## 1. What the audit found (2026-12-01)

| Check | Result |
|---|---|
| Secrets in tracked files (GitHub tokens, API keys, private keys) | none. The only matches are the token scrubber in `src/engine/index.js` and a placeholder text |
| Secrets in git history (6 commits) | none |
| Personal paths (`/home/...`), host names, private emails in files | none. Two emails are upstream authors inside `--help` fixtures (fzf, ripgrep), which is fine |
| Personal data in history | the author email of all 6 commits was a personal Gmail address; **rewritten to the GitHub no-reply address on 2026-12-01** (dates kept; the old history is in `.e2e/pre-rewrite-2026-12-01.bundle`, git-ignored) |
| Git-ignored | `.keys/` (catalog signing key), `.claude/`, `.e2e/`, `dist/`, `node_modules/` |
| License file | was missing; `LICENSE` (MIT) and `catalog/LICENSE.md` (CC0 + sources) added |
| Runtime dependency licenses (32 packages) | MIT 24, ISC 3, BlueOak 2, BSD-2 1, MPL-2.0 OR Apache-2.0 1 (DOMPurify), Python-2.0 1: all compatible with MIT |
| Catalog content | app names, licenses and links; summaries from Flathub, Homebrew and GitHub; Chinese summaries and notes drafted by AI from public descriptions. Icons and screenshots are **links** to Flathub, not files in the repo |
| CI | release, nightly catalog and agent-check workflows existed; `ci.yml` added: `npm test` on Linux, Windows and macOS for every push and pull request |
| Name | no other repo is called "awesome app store" (10 loose matches, at most 7 stars) |

## 2. Decisions (accepted by Gary on 2026-12-01)

| # | Decision | Recommendation |
|---|---|---|
| D1 | Code license | **MIT**, as `package.json` already says. Apache-2.0 would add a patent grant, at the cost of a longer license and a NOTICE requirement |
| D2 | License for the catalog's own text (scores, Chinese summaries, notes, tasks) | **CC0-1.0**, so other stores and lists can reuse it freely. Third-party summaries keep their source's terms (see §4) |
| D3 | Commit email in history | Rewrite the 6 commits to the GitHub no-reply address `81139203+gary1381@users.noreply.github.com` before the first push. There is no remote yet, so rewriting is free now and expensive later |
| D4 | Name | Keep "Awesome App Store" / "Awesome 应用商店". On GitHub, `awesome-*` usually means a link list, so the first README line must say it is an app |
| D5 | Who signs catalogs | Only CI on `main`, behind a GitHub environment that needs Gary's approval. Contributors never edit `curated.json`; they edit `overrides.json` and `zh.json`, and the pipeline regenerates and signs |
| D6 | Editor exclusions (`overrides.json` excludes VPN and proxy tools, among others) | Keep them in the public repo and explain the reason in CURATION.md. Hiding them would look worse once someone finds them |
| D7 | Windows/Mac builds | Publish them unsigned and marked **preview** until signing is bought (PRODUCT_PLAN §4 items 2–3), or publish Linux only at first. Recommendation: Linux AppImage/deb as the first release, Windows/Mac once a real machine has run the tests |

## 3. Steps

Steps marked **Claude** can be done in this checkout without an account. Steps marked **Gary** need the GitHub account, money or a decision.

### Phase A: make the repo publishable (all local, about half a day)

| # | Step | Who | Status |
|---|---|---|---|
| A1 | Add `LICENSE` (MIT) and `catalog/LICENSE` (CC0 for our text, plus where third-party text comes from) | Claude | done |
| A2 | Add `README.zh-CN.md`; first line of both READMEs: "an app store, not a list"; a "No telemetry" line | Claude | done (`README.zh-CN.md`) |
| A3 | Add `CONTRIBUTING.md` (zh + en): how to run, how to test, how to suggest an app (edit `overrides.json` / `zh.json`, never `curated.json`), commit style | Claude | done |
| A4 | Add `SECURITY.md`: this app downloads and runs programs, so security reports go through GitHub private vulnerability reporting, not public issues; what counts (recipe pointing at a wrong file, sandbox escape, signature bypass, MCP rule bypass) | Claude | done |
| A5 | Add `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1) | Claude | done (short version linking the full text) |
| A6 | Issue forms: bug report (asks for the in-app "copy problem report"), app suggestion, broken install on one OS; a pull-request template | Claude | done |
| A7 | `CODEOWNERS`: Gary must review `catalog/`, `tools/curate/data/`, `catalog/agent-verbs.json`, `src/engine/sandbox.js`, `src/engine/agent*.js`, `.github/` | Claude | done |
| A8 | `.github/workflows/ci.yml`: `npm test` on Ubuntu, Windows and macOS for every push and pull request. This is also the first time the tests run on Windows and Mac | Claude | done |
| A9 | Workflow safety review: pull requests from forks use `pull_request` (no secrets), never `pull_request_target`; the signing job runs only on `main` / schedule inside the `catalog-signing` environment; least `permissions:` per job | Claude | done: signing job runs only on `main`, in the `catalog-signing` environment; `ci.yml` has no secrets and a read-only token and fails a pull request that edits the signed files |
| A10 | Rename "What needs Gary" in PRODUCT_PLAN to "What needs the maintainer" and move purchase notes to a short "Funding needs" section | Claude | done (renamed; purchase notes left in place) |
| A11 | Rewrite commit authors (D3), then re-run the secret scan on the rewritten history | Claude, after Gary agrees | done |
| A12 | Back up `.keys/catalog-ed25519.pem` and move `.keys/catalog-ed25519-backup.pem` offline (keep no copy of the backup key on this computer) (password manager or encrypted USB). **If this key is lost, installed stores can never accept a new catalog** | Gary | done (Gary, 2026-12-02) |
| A13 | Add a second, offline "backup" public key that the app also accepts, so a lost or leaked main key can be replaced by a store update instead of breaking every install | Claude (code), Gary (keeps the backup key) | done: `catalog/catalog-key-backup.pub.pem`; the private half is in `.keys/catalog-ed25519-backup.pem` until Gary moves it offline |

### Phase B: create the GitHub repo (done 2026-12-02)

| # | Step |
|---|---|
| B1 | Create `gary1381/awesome-app-store`, **public**, empty (no README, so the push is clean) |
| B2 | Settings → Code security: secret scanning + push protection, Dependabot alerts and updates, private vulnerability reporting, CodeQL (JavaScript) |
| B3 | Settings → Environments: create `catalog-signing` with Gary as required reviewer; add secret `CATALOG_SIGNING_KEY` (content of `.keys/catalog-ed25519.pem`) to that environment only |
| B4 | Settings → Actions: "Require approval for all outside collaborators"; workflow permissions read-only by default |
| B5 | Branch protection on `main`: pull request + passing CI required, no force push (Gary can bypass for the first weeks) |
| B6 | Push `main` |
| B7 | Topics: `app-store`, `open-source`, `linux`, `electron`, `mcp`, `appimage`; description in English and Chinese |

### Phase C: first release (Gary approves, CI builds)

| # | Step |
|---|---|
| C1 | Watch the first CI run on all three OSes; fix what fails on Windows/Mac (expected: path and shell differences in tests). **Done 2026-12-02**: a CRLF checkout broke the catalog signature on Windows (fixed with `.gitattributes`); tests that assumed Linux now use the current OS or skip on Windows; all three are now required checks |
| C2 | Run the nightly catalog workflow once by hand; approve the signing step. **Done 2026-12-03** (run 46831789087): the first run showed 28 false Linux failures from libraries the bare CI image lacks, so the verify job now installs what an Ubuntu desktop has; the rerun was signed after Gary's approval, and the signature checks out locally with the app's keys. Hand runs sign but do not upload |
| C3 | Tag `v0.1.0`; the release workflow builds a **draft** release. Check the files, then publish it (the self-update feed reads published releases only). **Done 2026-12-03**: all three builds passed; the AppImage matched `latest-linux.yml` and its MCP mode answered. The Windows and Mac files were removed from the release (D7: unsigned, not tried on a real machine) |
| C4 | Mark the release "preview"; list what is not tested (Windows/Mac, see PRODUCT_PLAN §6). **Done 2026-12-03**: published as a GitHub prerelease with a "Known limits" section. Note: the self-updater has `allowPrerelease = false`, so the next version must be a full release (not a prerelease) for 0.1.0 users to get it |

### Phase D: tell people (optional, after C works)

| Where | What |
|---|---|
| HelloGitHub (monthly), 阮一峰《科技爱好者周刊》, V2EX 分享创造, 少数派 | Chinese: "不懂电脑也能装开源软件" |
| Hacker News "Show HN", r/linux, r/opensource | English: GitHub projects installed and used with one click, with a sandbox and an MCP server for AI agents |
| awesome-electron, awesome-mcp-servers, AppImageHub | list entries |

## 4. Licenses of the catalog content

| Content | Source | Terms | What to do |
|---|---|---|---|
| Our scores, tasks, Chinese summaries and notes | written here (AI drafts, editor-checked later) | ours | CC0 (D2) |
| English summaries from Flathub | each app's AppStream metadata, which declares `metadata_license` (usually CC0 or FSFAP) | permissive | credit Flathub in `catalog/LICENSE` |
| Summaries from Homebrew | Homebrew's cask data (BSD-2-Clause) | permissive, needs credit | credit Homebrew |
| GitHub repo descriptions | one-line descriptions written by each project | short factual text, no stated license | keep them short, link back to the repo |
| Icons and screenshots | linked from `dl.flathub.org`, not stored here | each app's own | no change; README says logos belong to their projects. The app loads them from Flathub, which the privacy note must say |
| App names and logos | each project | trademarks | a "names and logos belong to their owners" line |

## 5. Contribution flow for the catalog

```
contributor                      CI (pull request, no secrets)          maintainer          CI on main (catalog-signing env)
edit overrides.json / zh.json ─▶ npm test on 3 OSes              ─▶  review (CODEOWNERS) ─▶ nightly: build → verify on 3 OSes → sign → publish
                                 + signed files untouched                                     (Gary approves the signing step)
```

Rules: a pull request may never change `curated.json`, `curated.json.sig` or `catalog-key.pub.pem` (CI fails if it does); new agent verbs need a second review because they decide what AI agents may run.

## 6. Risks

| Risk | Guard |
|---|---|
| Someone gets a malicious recipe merged | recipes are generated, not hand-written; pinned sha256; CODEOWNERS review; install check on 3 OSes; signature |
| A workflow leaks the signing key | key only in the protected environment; no `pull_request_target`; jobs that touch fork code get no secrets |
| Signing key lost | offline backup (A12) and a backup public key in the app (A13) |
| Issues full of "app X does not install" | issue form asks for the in-app problem report; label by OS; nightly verify hides failing apps automatically |
| GitHub rate limits for new users | already handled: cached lookups, optional `gh` login or token |
| Windows/Mac users hit SmartScreen / Gatekeeper | D7: Linux first, the others marked preview until signing is bought |
