# Architecture

Because YARC self-updates, directory paths answer one review question: **can this touch pages, cookies, disk, or network?** Boundary rules are enforced by `test/unit/architecture.test.ts` and `.github/security/semgrep.yml` — move code rather than adding exceptions.

## Trust Model & State

- **Processes**: Main has full OS privilege. YARC UI runs sandboxed on `yarc://ui/` (`window.arc` via `src/preload/ui.ts`); web pages and extensions run sandboxed and untrusted.
- **State**: Main owns state (`src/main/browser.ts`, `state.json` via `core/store.ts`, SQLite `history.sqlite`/`work.sqlite`). Renderers get snapshots and dispatch typed `Action`s (`src/shared/actions.ts`).
- **Main tiers**:
  - **Sensitive** (`CODEOWNERS`, high gate risk): `core/` (views, windows, sessions, permissions, IPC guards, page scripts, stores), `net/` (adblock, extensions, `outbound.ts`, MCP `agent-server.ts`), `update/`, `sync/`, `importers/`, `index.ts`, `ipc.ts`.
  - **Open**: `features/` and `browser.ts` hold no direct privileges and call narrow sensitive helpers so new privileges appear in sensitive diffs.
- **Limit**: Main is one privilege domain; folders flag review scope, while actual walls are process sandboxing, `yarc://ui/` origin checks, and isolated worlds.

## IPC & Page Scripts

- **UI IPC**: Declare in `IPC` (`src/shared/ipc.ts`), expose in `preload/ui.ts`, register in `main/ipc.ts` via `handleUi`/`onUi` (blocks non-`yarc://ui/`), coerce every arg (`String`, `Number`).
- **Page IPC**: Declare in `PAGE_IPC`, register in `core/page-ipc.ts` (`handlePage`/`onPage`). Treat `e.senderFrame` and all args as hostile.
- **Fixed scripts**: Live in `core/page-scripts.ts`; interpolate numbers only via `Number()`.
- **`yarc://practice`**: Served per profile (`core/ui-origin.ts`) with `practice.html` + `assets/` only, no `ui.js`/`window.arc`, excluded from history/archive, driven solely by `tellPracticePage`.

## Bend Scripts

User Bend scripts (`docs/bends.md`) are the sole non-YARC page scripts:
- Served only by `core/page-bends.ts` for the requesting frame URL; run only by `src/preload/bends.ts`.
- Per-Bend isolated worlds (3000-3999): DOM only, no page globals, `require`, IPC, `window.arc`, or extension APIs.
- Blocked on `yarc://`, extension, DevTools, and store pages; disabled per machine until approved per content hash (`test/e2e/bend-walls.spec.ts`).
