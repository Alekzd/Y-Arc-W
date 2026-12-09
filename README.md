# YARC Work

YARC Work is an independent, open-source desktop web browser built on Electron 45, Chromium 156, React 19, and TypeScript 7, forked from [yenebeb/yarc](https://github.com/yenebeb/yarc) under **GPL-3.0-or-later**. It is not affiliated with, endorsed by, or derived from The Browser Company (Arc) or Zen Browser; references to Arc and Zen describe optional local data import compatibility only. It combines a vertical-sidebar browsing environment with a freeform **Pure Canvas** for web captures and a persistent **Work Canvas** powered by multi-provider AI (Direct HTTP APIs, Local CLI tools, and optional T3 Code integration).

## Core Features

- **Spaces and Isolated Profiles**: Separate Spaces mapped to isolated Electron session partitions (`persist:profile-<id>`), each with its own cookies, extensions, ad blocker, browsing history (`history.sqlite`), Canvases, and Work Canvases. Supports Dark Charcoal and Space Color chrome themes, plus ephemeral Incognito windows.
- **Vertical Sidebar with Collapsible Sections**: Organized into Favorites, **Pinned**, **CANVAS**, **WORK**, and **Today** sections with drag-and-drop reordering, folders, Live Folders, domain-based **Tidy Today** grouping, and configurable auto-archive.
- **Split View and Little Window**: Multi-pane Split View within a space, Peek overlay for external/pinned links, floating Little Window for quick links, and floating picture-in-picture video player cards.
- **TopToolbar and BookmarkBar**: Compact top toolbar with navigation controls, active URL/Canvas indicator, pinned extension actions, live Work agent presence chips, and an optional horizontal BookmarkBar with folder popovers and Arc/Zen/Chrome bookmark and session importers.
- **Command Bar**: Keyboard-driven omnibox (`Ctrl/Cmd+L` or `Ctrl/Cmd+T`) for URL navigation, tab/space switching, search engine queries, custom site searches, and command execution.
- **Pure Canvas (`Canvas`)**: Local freeform visual board for region and element captures (`Ctrl/Cmd+Shift+2`), interactive live capture views, text notes, shapes, arrows, freehand drawings, image embeds, and PNG export.
- **Work Canvas (`Work`)**: Node-based research and synthesis workspace (`@xyflow/react`) backed by `node:sqlite` (`work.sqlite`) per profile, featuring 6 typed nodes (`objective`, `card`, `table`, `checklist`, `draft`, `live_page`), directed edges, deterministic auto-layout, CSV/Markdown export, a bounded background browser worker pool (up to 3 concurrent `WebContentsView` workers), and an integrated `WorkComposer` with real-time execution logs.
- **Send to Canvas or Work Canvas**: Context-menu actions to send web content directly from any page: `Add Image to Canvas`, `Add Selection to Canvas`, `Send Page to Work Canvas`, `Send Link to Work Canvas`, and `Send Selection to Work Canvas`.
- **Chrome Web Store Extensions and Adblock Shield**: Extension installation and management (`electron-chrome-extensions`, `electron-chrome-web-store`) with toolbar pinning, paired with a built-in Ghostery adblocker using uBlock Origin filter lists and a per-site Adblock Shield popover.
- **Bends**: Per-site customization (visual look, element zapper, custom CSS, and isolated-world user scripts) with `.bend` file sharing and Arc Boost import.

## AI Provider Support

**T3 Code is completely optional.** YARC Work runs AI workflows out of the box on fresh machines without requiring T3 Code or any external orchestrator:

1. **Direct HTTP API (Zero CLI setup)**: Connect directly to **OpenAI / OpenAI-compatible** endpoints, **Anthropic Claude**, **Google Gemini**, or local **Ollama** (`http://127.0.0.1:11434/v1`). API keys are encrypted at rest using OS keychain storage (`safeStorage`) and never leave the main process.
2. **Local CLI Tools (Auto-detected on PATH)**: Automatically detects installed CLI agents (`claude`, `codex`, `opencode`, `gemini`, `ollama`) and supports custom CLI presets (`cli-presets.json`) with bidirectional Streamable HTTP MCP integration (`127.0.0.1:47821/mcp`), per-space `Nothing` / `Read` / `Act` access controls, and Guard-Write user approvals.
3. **T3 Code Bridge (Optional)**: When T3 Code is installed locally, YARC Work discovers its provider catalog and supports per-canvas thread binding without extra setup.

See [docs/providers.md](docs/providers.md) for full provider configuration, CLI templates, MCP details, and the security model.

## Installation

### Universal Installers

Prebuilt installers are produced per platform:

- **Windows**: Universal NSIS installer (`YARC-Work-Setup-<version>.exe`, `x64` + `arm64`) and Portable executable (`YARC-Work-Portable-<version>-x64.exe`)
- **macOS**: Universal DMG (`YARC-Work-<version>-universal.dmg`)
- **Linux**: AppImage and `.deb` (`YARC-Work-<version>-<arch>.AppImage`, `YARC-Work-<version>-<arch>.deb`, `x64` + `arm64`)

### Building from Source

Prerequisites: **Node.js >= 22.12.0** (Node 24 recommended), **pnpm 12** (`corepack enable`), and **Git**.

```bash
pnpm install
pnpm dev
```

Common build and packaging commands:

```bash
pnpm dev                # Start in development mode (isolated dev profile)
pnpm build              # Build main, preload, and renderer bundles into out/
pnpm dist:win           # Package Windows Universal NSIS installer (x64+arm64) + Portable (x64) into release/
pnpm dist:win:universal # Package Windows Universal NSIS installer only into release/
pnpm dist:win:portable  # Package Windows Portable x64 executable only into release/
pnpm dist:mac           # Package macOS Universal DMG and ZIP into release/ (macOS host)
pnpm dist:linux         # Package Linux AppImage and .deb into release/ (Linux host)
```

## Keyboard Shortcuts

| Action | Windows / Linux | macOS |
|---|---|---|
| New Tab / Command Bar | `Ctrl+T` | `Cmd+T` |
| Edit URL | `Ctrl+L` / `Alt+D` | `Cmd+L` |
| Toggle Sidebar | `Ctrl+S` | `Cmd+S` |
| New Canvas | `Ctrl+Alt+Shift+C` | `Cmd+Alt+Shift+C` |
| New Work Canvas | `Ctrl+Alt+Shift+W` | `Cmd+Alt+Shift+W` |
| Capture to Canvas | `Ctrl+Shift+2` | `Cmd+Shift+2` |
| Close Tab | `Ctrl+W` / `Ctrl+F4` | `Cmd+W` |
| Reopen Closed Tab | `Ctrl+Shift+T` | `Cmd+Shift+T` |
| Pin / Unpin Tab | `Ctrl+D` | `Cmd+D` |
| Add Split View | `Ctrl+Shift+=` | `Ctrl+Shift+=` |
| Close Split View | `Ctrl+Shift+-` | `Ctrl+Shift+-` |
| Toggle Bookmark Bar | `Ctrl+Shift+B` | `Cmd+Shift+B` |
| New Window | `Ctrl+N` | `Cmd+N` |
| New Incognito Window | `Ctrl+Shift+N` | `Cmd+Shift+N` |
| New Little Window | `Ctrl+Alt+N` | `Cmd+Alt+N` |
| Settings | `Ctrl+,` | `Cmd+,` |

All remappable shortcuts can be customized in **Settings -> Keyboard Shortcuts**.

## Attribution and License

YARC Work is licensed under **GPL-3.0-or-later** and is a modified fork of [yenebeb/yarc](https://github.com/yenebeb/yarc) (Copyright © 2026 YARC contributors). Not affiliated with The Browser Company or Zen Browser. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for full license terms, trademark disclaimers, and third-party notices.
