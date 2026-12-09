# Contributing to YARC Work

## Prerequisites

- **Node.js**: `>= 22.12.0` (Node 24 recommended)
- **pnpm**: `12.16.1` (pinned via `packageManager` in `package.json`; run `corepack enable`)
- **Git**

## Local Workflow

```bash
pnpm install       # Install dependencies and download the Electron binary
pnpm dev           # Launch YARC Work in development mode (isolated dev profile)
pnpm typecheck     # Run TypeScript strict type checking across all configs
pnpm test          # Run Node unit test suite (test/unit/**/*.test.ts)
pnpm build         # Build production main, preload, and renderer bundles into out/
pnpm test:e2e      # Build production bundles and run Playwright Electron E2E suite
```

## Project Layout

```text
src/
  main/
    index.ts       App entry point and lifecycle
    browser.ts     Browser state controller (unprivileged)
    ipc.ts         Single registration point for UI IPC handlers
    core/          Sensitive tier: views, windows, sessions, permissions, IPC guards, SQLite stores, CLI runner
    net/           Sensitive tier: adblock, extensions, outbound HTTP, local MCP server (agent-server.ts)
    sync/          Sensitive tier: encrypted history and sidebar sync
    update/        Sensitive tier: auto-updater and Ed25519 signature verification
    importers/     Sensitive tier: Arc, Zen, and Chromium importers
    features/      Unprivileged feature modules (tabs, splits, spaces, canvas, work, bends, commands)
  preload/         Sandboxed preload scripts (ui.ts, bends.ts, adblock-scriptlets.ts)
  renderer/src/    React 19 UI (Sidebar, TopToolbar, CommandBar, Settings, Canvas, Work Canvas)
  shared/          Platform-agnostic types, keymaps, IPC contracts, provider schemas (no Node/Electron imports)
test/
  unit/            node:test unit tests (architecture, design tokens, parsers, stores, runners)
  e2e/             Playwright specs driving packaged/built Electron windows
docs/              Architecture, Canvas, Agents/MCP, Providers, Design, and Testing documentation
build/             App icons, macOS entitlements, Windows NSIS installer script
scripts/           Packaging hooks, icon rendering, and release utilities
```

## Architecture and Code Conventions

- **Process and Tier Boundaries**: `test/unit/architecture.test.ts` enforces strict import rules:
  - `src/shared/` cannot import `electron` or Node built-in modules.
  - `src/main/core/` can only import `core/` and `shared/`.
  - `src/main/features/` and `src/main/browser.ts` cannot directly invoke privileged APIs (`ipcMain`, `webPreferences`, `executeJavaScript`, `fetch`, `child_process`, `safeStorage`, `session.fromPartition`, `.debugger`). Add narrow helpers in `core/` or `net/` instead.
  - All UI IPC channels must be defined in `src/shared/ipc.ts` and registered in `src/main/ipc.ts` or `core/`.
- **Design Tokens**: UI styles must consume tokens from `src/renderer/src/tokens.css` (enforced by `test/unit/design-tokens.test.ts`). See [docs/design.md](docs/design.md).
- **Testing Rules**: Keep unit tests runnable under `node --experimental-strip-types` (avoid TypeScript parameter properties, enums, and namespaces in imported modules). Follow [docs/testing.md](docs/testing.md) for Playwright E2E tests (isolated app/profile per test, no fixed sleeps, no external internet dependencies).

## Pull Request Checklist

- [ ] `pnpm typecheck` passes with zero errors
- [ ] `pnpm test` passes (including `architecture.test.ts` and `design-tokens.test.ts`)
- [ ] `pnpm build` succeeds cleanly
- [ ] `pnpm test:e2e` passes for affected areas
- [ ] No hardcoded local paths, usernames, API keys, or tokens in code, tests, or fixtures
- [ ] New UI or provider settings do not expose raw secrets over IPC to renderer views
- [ ] Documentation updated (`README.md` or `docs/*.md`) when user-facing behavior or configuration changes
