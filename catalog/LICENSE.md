# Catalog data license

The code of Awesome App Store is MIT-licensed (see `LICENSE` at the repo root).
This file covers the data in `catalog/` and `tools/curate/data/`.

## Our own data: CC0-1.0

What this project writes itself is dedicated to the public domain under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/): use it for
anything, with or without credit. That covers:

- the task list (`tasks.json`) and the task assigned to each app;
- scores, score parts and the selection;
- recipes (the pinned download steps) and verification results;
- Chinese names, Chinese summaries (`summary_zh_source: "draft"` or `"editor"`) and the
  "why we recommend it" notes (`note_zh`, `note_en`), including AI-drafted ones;
- agent verbs (`agent-verbs.json`), shelves and editor overrides.

## Data from other projects

Some fields are copied from other catalogs. They keep their source's terms:

| Field | Source | Terms |
|---|---|---|
| English summary, Chinese summary (`summary_zh_source: "flathub"`), install counts | [Flathub](https://flathub.org) AppStream metadata | each app's declared `metadata_license`, usually CC0-1.0 or FSFAP |
| English summary, 30-day installs | [Homebrew](https://formulae.brew.sh) cask API | BSD-2-Clause (Homebrew) |
| English summary, download URL, hash | [Scoop](https://scoop.sh) Main and Extras buckets | Unlicense |
| Distribution counts | [Repology](https://repology.org) | facts; credit Repology |
| Repo description, stars, release dates, licenses | the GitHub API, written by each project | short factual text; link back to the repo |
| Section names for some apps | awesome lists linked in `catalog.json` | mostly CC0-1.0; see each list |

## Names, logos, screenshots

App names, icons and logos belong to their projects and may be trademarks. Icons
and screenshots are not stored in this repo: the catalog links to the copies
on Flathub (`dl.flathub.org`), and the app loads them from there.

## Signature

`curated.json.sig` is an Ed25519 signature made with the project's private
key. A fork that changes `curated.json` must make its own key pair and replace
`catalog-key.pub.pem` (see docs/CURATION.md).
