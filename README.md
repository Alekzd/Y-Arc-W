# YARC Work

Open-source desktop browser (Electron 45, Chromium 156, React 19, TypeScript 7), forked from [yenebeb/yarc](https://github.com/yenebeb/yarc) under **GPL-3.0-or-later**. Not affiliated with, endorsed by, or derived from The Browser Company (Arc) or Zen Browser; Arc/Zen references describe optional local import compatibility only.

## Features

- **Spaces & Profiles**: Isolated Electron partitions (`persist:profile-<id>`) per profile with separate cookies, extensions, adblock, SQLite history (`history.sqlite`), Canvases, Work Canvases, and ephemeral Incognito windows.
- **Vertical Sidebar**: Favorites, Pinned (folders, Live Folders), CANVAS, WORK, and Today sections with drag-and-drop, Tidy Today domain grouping, and auto-archive.
- **Views & Chrome**: Multi-pane Split View, Peek overlay, Little Window, floating media controls, TopToolbar, optional BookmarkBar, and Command Bar (`Ctrl/Cmd+L` or `Ctrl/Cmd+T`).
- **Pure Canvas & Work Canvas**: Freeform visual board (`Ctrl/Cmd+Shift+2` captures, notes, shapes, PNG export) plus SQLite-backed node workspace (`work.sqlite`) with typed nodes, auto-layout, CSV/Markdown export, bounded background browser workers, and context-menu send actions.
- **Extensions, Adblock & Bends**: Chrome Web Store extensions with toolbar pinning, built-in Ghostery adblocker (uBlock Origin lists), and per-site Bends (look, zapper, CSS, isolated-world scripts, `.bend` export, Arc Boost import).

## AI Providers

T3 Code is optional; AI workflows run standalone:
1. **Direct HTTP APIs**: OpenAI/OpenAI-compatible, Anthropic Claude, Google Gemini, local Ollama (`http://127.0.0.1:11434/v1`). Keys stay in main process via OS `safeStorage`.
2. **Local CLI & MCP**: Auto-detects `claude`, `codex`, `opencode`, `gemini`, `ollama`, supports `cli-presets.json`, and exposes local Streamable HTTP MCP (`127.0.0.1:47821/mcp`) with per-space `Nothing`/`Read`/`Act` access and write approvals.
3. **T3 Code Bridge (Optional)**: Auto-discovers local catalogs and canvas thread binding when installed.

Details: [docs/providers.md](docs/providers.md), [docs/agents.md](docs/agents.md).

## Build from Source

Requires Node.js `>= 22.12.0` (24 recommended), pnpm `12` (`corepack enable`), Git.

```bash
pnpm install
pnpm dev                # Isolated dev profile
pnpm build              # Production bundles in out/
pnpm dist:win           # Windows Universal NSIS (x64+arm64) + Portable (x64)
pnpm dist:mac           # macOS Universal DMG + ZIP (macOS host)
pnpm dist:linux         # Linux AppImage + .deb (Linux host)
```

Remap shortcuts in **Settings -> Keyboard Shortcuts**.

## Attribution & License

**GPL-3.0-or-later**. Forked from [yenebeb/yarc](https://github.com/yenebeb/yarc) (Copyright (c) 2026 YARC contributors). Not affiliated with The Browser Company or Zen Browser. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
