# How AI agents can actually use the apps

Research notes and a design, 2026-11-19. Question: once the store has installed an app, how can an AI agent use its **functions**? Most apps are built for a mouse and keyboard, some have only a command line, and few have MCP or an API.

## Short answer

Every app has more ways in than its window. For each app the store finds the **best working way in**, proves it works with a small real task, and shows it to agents as typed tools. The agent never needs to know which way was used.

The ways in, best first:

| # | Way in | What the agent gets | Speed and reliability | Typical apps |
|---|---|---|---|---|
| 1 | **The app's own MCP server** (official or community) | Tools written by people who know the app | Best when it exists and is kept up | Blender, GIMP 3, FreeCAD, KiCad, LibreOffice, Obsidian plugin |
| 2 | **The app's API** (REST, WebSocket, IPC, named pipe) | Exact actions on the running app | Fast, exact | OBS (WebSocket built in), Zotero (local API), Anki (AnkiConnect), Joplin, Syncthing, mpv, Audacity (mod-script-pipe) |
| 3 | **The app's scripting engine, run headless** | The agent writes a short script against the app's real object model, and the store runs it | Very capable; one call does many steps | Blender `--background --python`, LibreOffice UNO, GIMP Script-Fu/Python, Krita, FreeCAD, Inkscape `--actions` |
| 4 | **A command line or headless mode**, including CLIs hidden inside GUI packages | Typed verbs (convert, export, resize…) | Fast, exact, easy to test | ffmpeg, yt-dlp, pandoc, `soffice --convert-to`, `inkscape --export`, `darktable-cli`, `kicad-cli`, `keepassxc-cli` |
| 5 | **The document file itself** | Edit the project or document file with a library, then let the app render or open it | Exact; doesn't need the app running | .docx/.xlsx/.odt, .svg, Kdenlive/Shotcut (MLT XML), .blend through Blender |
| 6 | **The accessibility tree** (AT-SPI on Linux, UI Automation on Windows, AX on macOS), or Chrome DevTools for Electron apps | Click and fill named buttons, menus and fields | Works for most GTK, Qt, LibreOffice and Windows apps; slower, more brittle | Any GUI app with good accessibility |
| 7 | **The web UI through a browser driver** | Pages driven by the accessibility snapshot | Good for the store's own web apps (they already run on localhost) | CyberChef, it-tools, any `static` or `web` app |
| 8 | **Pixels**: screenshot plus a vision model clicking | Anything on screen | Slowest, least reliable; last resort, in a hidden virtual screen | Games, canvases, apps with no accessibility |

Every well-known open-source GUI app named in this table reaches way 1, 2, 3 or 4. Ways 6–8 are the fallback, not the plan.

## Built so far (2026-11-19)

The first step of the plan below is built and tested on Linux. Agents reach apps through ways 4 (command line, including the CLI hidden in KeePassXC's AppImage) and 7 (a local web app's link).

| Piece | Where |
|---|---|
| MCP server over stdio, six tools: `find_app`, `list_apps`, `app_tools`, `app_run`, `install_app`, `open_app` | `src/mcp/server.js`, started by `aas mcp` |
| Verb rules: validation, typed inputs, argument templates, judging the result, activity log, approval requests | `src/engine/agent.js` |
| Entry points used by MCP, the CLI and the UI | `src/engine/agent-hub.js` |
| Reviewed verbs for yt-dlp, CyberChef, KeePassXC, LibreOffice | `catalog/agent-verbs.json` ([format](CATALOG_FORMAT.md#agent-what-ai-agents-may-do)) |
| Apps already on the computer (LibreOffice from the system) | recipe step `find-system` |
| Terminal access for agents without MCP: `aas find`, `aas tools`, `aas do`, `aas agent …`, `aas agent skill` (SKILL.md) | `src/cli/aas.js`, `src/engine/agent-skill.js` |
| Settings → AI agents (on/off, workspace, install policy, sensitive verbs, connect lines, recent activity) and an approval banner on every page | `src/renderer/app.js` |
| Nightly check: install each app with verbs into a fresh store and run every verb's `check` | `tools/agent-check/check.js`, `.github/workflows/agent-check.yml` |
| Tests | `test/agent.test.js` (10), `test/mcp.test.js` (5) |

**Verbs, each run for real on this computer** (Ubuntu 22.04, sandboxed, 2 cores):

| App | Verb | Real task | Result | Time |
|---|---|---|---|---|
| LibreOffice (system 7.3) | `convert_document` | notes.txt → PDF, meeting.txt → .docx | real PDF (8.9 KB) and .docx with the right text | 3.3–15 s ¹ |
| yt-dlp 2026.10.26 | `video_info` | Wikimedia Commons `Example.ogg` | JSON: title "Example", 6.1 s, uploader, date | 1.6 s |
| yt-dlp | `download_video` (audio only) | same page | `Example [2435766].ogg`, 105 KB, Ogg | 3.8 s |
| yt-dlp | `run` (generic) | `--version` | `2026.10.26` | 0.8 s |
| KeePassXC 2.7.12 | `generate_password` | 28 characters, no look-alikes | off until turned on; then a password | 5.2 s |
| CyberChef 11.5 | `open_recipe` | To Base64 of "hello agent" | link opens with the recipe, output `aGVsbG8gYWdlbnQ=` | 1.2 s |

¹ Cores 14–15 were shared with other long jobs (load average 25 on 16 cores). The same conversion takes 1.9 s on an idle core.

**Refused, as designed:** a file outside the AI workspace; a URL input of `--exec=touch /tmp/pwned` (values may not start with `-`); a KeePassXC verb the person had not turned on; a file the sandboxed app tried to read outside its folders.

**A real agent.** Claude Code (`claude -p`, Haiku, a temporary `--mcp-config` with `--strict-mcp-config`) got: "turn meeting.txt into a .docx, and get the title and length of this video". It used `find_app` → `app_tools` → `app_run` for LibreOffice and yt-dlp, and answered with the .docx path and "Example, about 6.1 s". 8 turns, 19 s, $0.007.

**Approvals.** `install_app` asks the person in the agent's own window when the client supports MCP elicitation (tested with a protocol client). Otherwise the store shows a banner, and `aas agent allow <id>` works from a terminal. With the store open, the agent waited, the banner appeared within 2 s, and after Allow the install finished in 22 s, with progress sent back to the agent.

**Found on the way.** The KeePassXC 2.8.0 AppImage needs glibc 2.38, so it cannot run on Ubuntu 22.04. The install check used to pass it because it only looked for the file. The check now runs `ldd` on Linux and fails builds that need newer system libraries.

**Not done yet.**
- Windows and Mac runs. The verbs have `os` entries for KeePassXC, and the nightly workflow covers all three systems, but nothing has run there yet.
- Merging `agent-verbs.json` into the real signed catalog's build. CyberChef is not in the real catalog yet.
- The steps after step 1 of "What to build first" below.

## Why not just let the agent click (ways 6–8)?

Agents that see and click the screen have improved a lot, but going through an app's API is still faster and more reliable.

| Evidence | Result |
|---|---|
| OSWorld-Verified (short desktop tasks), Oct 2026 | Best agent framework 90.2%, Claude Fable 5 ≈ 86%, human baseline 72.4% ([leaderboard summary](https://presenc.ai/research/osworld-computer-use-leaderboard-2026), [Yutori](https://yutori.com/leaderboards/osworld-verified)) |
| OSWorld 2.0 (long, multi-app tasks) | Best strict completion 44.3% ([Snorkel](https://snorkel.ai/leaderboard/os-world-2-0/)) |
| AXIS, Microsoft Word, 50 tasks | Clicking (UFO): 52% success, 59.5 s average. Using the API: 84% success, 29.9 s ([AXIS, ACL 2025](https://arxiv.org/abs/2409.17140)) |
| UFO² (Windows): adding app APIs to clicking | +6.1 points (GPT-4o) and +8.2 points (o1) success on office tasks ([UFO²](https://arxiv.org/abs/2504.14603)) |
| CLI-Anything (HKU): generated CLIs for GUI apps | 83 CLI harnesses (Blender, GIMP, Inkscape, Krita, LibreOffice, Zotero, Kdenlive, Shotcut…); 87.8% of calls to its hub come from agents ([paper](https://arxiv.org/html/2606.03854), [repo](https://github.com/HKUDS/CLI-Anything)) |

Each click costs one model call and each step can fail, so long click chains multiply errors. A single "export as PDF" API call has one chance to fail, not twenty.

## Checked on this computer (2026-11-19, 2 cores)

| Probe | Result |
|---|---|
| LibreOffice 7.3 headless: `soffice --headless --convert-to docx report.txt` | Worked; 11.9 s including a cold start |
| GIMP 2.10 batch mode: load, scale to 128×128, save with Script-Fu | Worked; 10.9 s; output checked as a 128×128 PNG |
| KeePassXC AppImage installed by the store | Ships `keepassxc-cli` and `keepassxc-proxy`; `AppRun cli …` runs the CLI. The store currently links only the GUI. |
| Accessibility tree (AT-SPI, GNOME on Wayland) | Readable: 46 apps on the bus. LibreOffice 5,633 nodes, Nautilus 1,091. Chromium and Electron apps expose almost nothing: Chrome 5 nodes, the store's own Electron window 2, Codex 3 |

What this means:
- Ways 3 and 4 work today for the two biggest office and image apps, at about 10 s per job; a resident LibreOffice listener would remove most of the cold start.
- GUI packages often hide a real CLI. The catalog should record **every** useful executable in a package, not just the main one.
- Accessibility works well for GTK, Qt and LibreOffice apps. Chromium and Electron apps need `--force-renderer-accessibility`, or better, the Chrome DevTools Protocol (CDP). The store launches these apps itself, so it can add the flag or a debugging port.

## What exists to build on

| Piece | What it gives us | Status |
|---|---|---|
| [CLI-Anything](https://github.com/HKUDS/CLI-Anything) (HKU) | A coding agent reads an app's **source code**, maps GUI actions to backend calls, and generates a Python CLI with `--json`, REPL, undo, tests that check real output files, and a SKILL.md | 83 harnesses; check the license in the repo (reports differ); needs source, which every store app has |
| `--help` → typed tool: [cli2mcp](https://github.com/yaacov/cli2mcp), any-cli-mcp-server, AutoMCP | Generic CLI wrappers | Young; our CLI Studio parser (`src/engine/helpparse.js`) already does this |
| [tldr-pages](https://github.com/tldr-pages/tldr) | Short, real usage examples for thousands of commands, as a zip/JSON index | Good "how to use it" text for agents |
| [Fig/Amazon Q completion specs](https://github.com/withfig/autocomplete) | Declarative subcommand, option and argument specs for hundreds of CLIs | Better than parsing `--help` for big CLIs (git, docker, ffmpeg…) |
| Accessibility MCP servers: [Touchpoint](https://pypi.org/project/touchpoint-py/) (Linux/Win/Mac), [computer-mcp](https://github.com/commandAGI/computer-mcp), [linux-desktop-mcp](https://pypi.org/project/linux-desktop-mcp/), Pathlight, [kwin-mcp](https://discuss.kde.org/t/kwin-mcp-mcp-server-for-gui-automation-using-kwins-eis-interface-and-virtual-sessions/44678) (agent runs in its own virtual KDE session) | Way 6 without writing it ourselves | Alpha or early; pick one and pin it |
| D-Bus MCP: [mcdbus](https://pypi.org/project/mcdbus/), [deskbrid](https://mcpservers.org/servers/coe0718/deskbrid) | Media players (MPRIS), KDE, notifications, clipboard | Linux only |
| Electron over CDP: [electron-mcp-server](https://npmjs.com/package/electron-mcp-server) and others | Clicks, forms and reads inside Electron apps | Needs the app started with a debugging port |
| [trycua/cua](https://github.com/trycua/cua) (MIT) | Sandboxed VMs or containers for screen-driving agents; drives apps without taking the user's cursor | Good for way 8 and for testing |
| Vision models: UI-TARS (open weights, v1), OmniParser V2 (screen → elements) | Way 8 on local hardware | UI-TARS-2 weights not confirmed open |
| [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) / [Cloudflare Code Mode](https://blog.cloudflare.com/code-mode-mcp/) | The agent writes code against a typed API instead of making many tool calls; Cloudflare puts a whole API behind 2 tools (`search`, `execute`) | Keeps hundreds of app tools from flooding the agent's context |
| [Agent Skills](https://www.anthropic.com/news/donating-agent-skills-to-the-agentic-ai-foundation) (SKILL.md) | One instructions file per app that 70+ agent products read | Open standard (Agentic AI Foundation) |
| [MCP Bundles (.mcpb)](https://github.com/modelcontextprotocol/mcpb) | One-file packaging for local MCP servers | Used by Claude Desktop and by Windows' agent registry |
| [MCP Apps](https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/) (stable 2026-01-26) | A tool can show a small interactive UI inside the chat | For handing a visual choice back to the human |
| [Windows On-device Agent Registry](https://learn.microsoft.com/en-us/windows/ai/mcp/overview) | Windows 11 lists local MCP servers ("agent connectors") for all agents, with consent and audit | Preview; registration through MSIX or MCPB |
| macOS | App Intents → MCP is only rumoured (26.1 beta code); third-party [intents-mcp](https://mcpservers.org/servers/vladuzh/intents-mcp) bridges Shortcuts | Watch, don't build on yet |

## Design: the store's agent layer

### 1. Each catalog app gets an `agent` section, curated and verified like its install recipe

```jsonc
"agent": {
  "surfaces": [
    { "way": "cli", "exec": "soffice", "start": null,
      "verbs": [
        { "name": "convert_document", "summary": "Convert a document to another format",
          "input": { "file": "path", "to": { "enum": ["pdf", "docx", "odt", "xlsx", "html", "txt"] } },
          "argv": ["--headless", "--convert-to", "{to}", "--outdir", "{out}", "{file}"],
          "output": { "files": "{out}/*.{to}" },
          "safety": "creates-files" } ] },
    { "way": "script", "engine": "uno-python", "start": ["soffice", "--headless", "--accept=pipe,name={pipe};urp;"],
      "api_doc": "skills/libreoffice-uno.md", "safety": "creates-files" },
    { "way": "mcp", "package": "mcp-libre@<pinned>", "sha256": "…", "safety": "modifies-documents" }
  ],
  "verified": { "linux": { "ok": true, "task": "convert sample.odt → pdf", "check": "%PDF magic, 1 page", "at": "…" } },
  "sensitive": false
}
```

- **As built**, the section is simpler: one `verbs` list, each verb naming its `way` (`cli` or `url`). The format is in [CATALOG_FORMAT.md](CATALOG_FORMAT.md#agent-what-ai-agents-may-do). Script and MCP surfaces come later.
- **Verbs** are the human task cards' twins. "Convert to Word" on the card and `convert_document` for the agent come from one reviewed entry.
- **Every surface is checked nightly** with a small real task, judged by the output file (magic bytes, page count, image size), as CLI-Anything does. A surface that fails is hidden, exactly like a failed install recipe.
- **Hidden executables are listed**: `keepassxc-cli`, `kicad-cli`, `darktable-cli`, `FreeCADCmd`, `melt`.

### 2. Where the surfaces come from (built offline in CI, never on the user's computer)

| Source | For | How |
|---|---|---|
| Existing MCP servers in the MCP Registry, pinned by version and sha256 | Apps with a good one (Blender, GIMP 3, KiCad, FreeCAD…) | The curation pipeline looks each app up; a human approves; the store installs it next to the app |
| App APIs: OpenAPI → MCP, or a small hand-written adapter | OBS, Zotero, Anki, Joplin, Syncthing, qBittorrent, mpv, Audacity | One adapter per protocol, reused by every app that speaks it |
| `--help`, Fig specs, tldr examples → typed verbs | Every CLI and hidden CLI | `helpparse.js` already exists; Fig specs and tldr fill gaps; an editor names the 3–10 verbs that matter |
| **CLI-Anything-style generation from source** | Big GUI apps with no API | A coding agent in CI reads the GitHub source, writes a harness and tests, and a human reviews before it enters the signed catalog. Reuse CLI-Anything harnesses where the license allows |
| Accessibility recordings | Apps with none of the above | Record a named sequence (menu → item → field) once on the accessibility tree, replay as a verb, re-check nightly |

### 3. How the store runs them

- **One MCP server, few tools.** Agents see `find_app`, `install_app`, `list_apps`, `open_app`, plus two tools for everything else: `app_tools(app, query)`, which searches the verbs, and `app_run(app, verb, input)`. This is Code Mode's idea: hundreds of verbs, but only what the task needs enters the agent's context. Agents that support MCP code execution can instead get a typed module per app and write a short script.
- **The store starts the app the right way.**
  - Headless verbs run in the sandbox with no window.
  - Apps with an API start with it switched on, a random localhost port and a fresh password (OBS WebSocket, Electron debugging port, LibreOffice listener).
  - Chromium and Electron apps get `--force-renderer-accessibility` when way 6 is used.
  - The store already owns launching, so none of this needs the user.
- **Screen-driving happens out of the user's sight.** Ways 6–8 run in a separate virtual session (a hidden X/Wayland screen on Linux, a separate desktop on Windows, cua-style), so the agent never takes the user's mouse. A "Watch" button shows the session live.
- **Hand-over for judgment calls.** When the work needs taste (a photo crop, a video cut), the agent prepares the project, then opens it in the GUI for the person: "the draft is open in Kdenlive". MCP Apps can show a small preview in the chat.
- **Skill files for agents without MCP.** The same `agent` section produces a SKILL.md per app that calls `aas run <app> <verb> --json`, for Hermes, Grok Bot, Codex in a terminal, and others.
- **OS registries.** Later, register the store's MCP server with Windows' agent registry (MCPB package) so every Windows agent finds it.

### 4. Safety rules that the store enforces (hints alone are not enough)

MCP's `readOnlyHint` and `destructiveHint` are only hints: the spec says clients must not trust them. Still, set them correctly, because clients act on them. Codex running unattended refused every MCP call not marked read-only in our pm1 work (pm1 lesson #8). So `find_app`, `list_apps`, `app_tools` and read-only verbs carry `readOnlyHint: true`. Enforcement lives in the store:

| Class | Examples | Rule |
|---|---|---|
| read-only | metadata, probe, list layers | Allowed |
| creates-files | convert, export, render, download | Allowed; writes only into the AI workspace folder |
| modifies-documents | edit a user's file in place | Asks once per file in the store window, and keeps a copy first |
| sensitive | password managers (KeePassXC), email, finance, browser profiles | **Off by default.** Enabling it is per app and per verb (e.g. "generate a password" yes, "read entries" no) |
| network | yt-dlp, sync, upload | Per app; shown in the activity log |

- Apps run as an argument list with no shell, inside the sandbox, with time, output and CPU limits.
- Whatever an app returns is data for the agent, not instructions.
- Every agent action appears in the activity log.

## A worked example

User to any agent: "Put the charts from Q3.xlsx into a two-page PDF report with our logo."

1. `find_app("spreadsheet to pdf report")` → LibreOffice (installed). `app_tools("libreoffice", "pdf")` returns `convert_document` and the UNO script surface.
2. The agent writes a short UNO script (way 3): open Q3.xlsx, copy the 3 charts into a Writer document, insert the logo, and save as PDF. `app_run` executes it headless in the sandbox.
3. The store checks that the output is a 2-page PDF and returns the path in the AI workspace.
4. No window opened. If the agent had asked to replace Q3.xlsx itself, the store would have asked the user first.

## What to build first

1. ✅ **`agent` section and the two meta-tools** (`app_tools`, `app_run`) on top of the planned MCP server, with verbs for the apps already in the test catalog: yt-dlp, CyberChef (recipe URL), KeePassXC (`generate` only; the rest marked sensitive) and LibreOffice convert. *Built; see "Built so far".*
2. ✅ **Nightly surface checks** in the catalog CI, beside the install checks. *Script and workflow built; checked locally on Linux.*
3. **Headless LibreOffice, GIMP, Inkscape, ffmpeg and pandoc verbs.** These cover documents, images, vectors, audio/video and text conversion: most everyday tasks.
4. **API adapters** for OBS, Zotero, Anki and mpv; existing MCP servers for Blender and KiCad.
5. **The source-to-CLI generator in CI** (CLI-Anything approach) for the next tier of GUI apps.
6. **Accessibility fallback** with one pinned library (Touchpoint or linux-desktop-mcp), running in a hidden session.

Not planned: pixel-only control as a normal route. It stays a last resort for apps nothing else reaches.
