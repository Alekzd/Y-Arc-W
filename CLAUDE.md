# YARC Work — Engineering Notes

Electron 45 / Chromium 156, React 19, TypeScript 7, electron-vite 6. Platforms: macOS first, Windows second, Linux third.

## Enforced Contracts

Move code instead of adding exceptions:
- Process/tier/IPC/script/strip-types/e2e: `test/unit/architecture.test.ts`
- CSS hex-color & `SIDEBAR_CSS_LENGTHS`: `test/unit/design-tokens.test.ts`
- Packaging hooks: `test/unit/build-hooks.test.ts`

## Engineering Discipline

- **Naming & comments**: Multi-letter names everywhere (params/callbacks too); `_` only for unused params. Comments only for external *why* (Electron/Chromium/OS/site quirk, security, ordering). >500-line file = split smell.
- **Main-process cost**: High-frequency events (blocked requests, downloads) use `emitSlowly()`, not `emitSoon()`. Panel-only data reaches overlay only via `withPanelData`. Create UI `WebContents` lazily; close child `WebContents` with its window (Electron does not).
- **State & windows**: Main owns state (`browser.ts`, `core/store.ts`); renderers get snapshots and dispatch typed `Action`s. Multi-window shares one `Browser`; `use(win)` swaps per-window fields (`features/window-state.ts`). Incognito = separate `Browser`, in-memory `Store`/`History`, `incognito-<id>`, no extensions/sync.
- **Shortcuts & E2E**: Physical keys in `before-input-event` (`shared/keymap.ts`); E2E uses `wc.sendInputEvent`. E2E reads `globalThis.arcBrowser` untyped — grep `test/` on renames; wait for DOM before measuring.
- **Clean-room & icons**: Never trace/measure another browser or read/commit real Arc Boosts cache. Icons: edit `build/icon.svg`/`icon-small.svg`, run `pnpm exec electron scripts/render-icons.mjs`.

## Settled Decisions

- **Legacy IDs**: Keep `org.arcshell.browser`, Windows `ArcShell*` registry/ProgIDs, `Arc Shell` profile migration (`core/profile-dir.ts`). Never recreate `yenebeb/arc-shell` (old installs follow redirect).
- **Google sign-in & Sync**: Needs Electron UA with app-name stripped (spoofed Chrome UA fails). Chrome Sync unavailable; use importers.
- **No Widevine DRM**: Castlabs ECS lags upstream Chrome CVE fixes.
- **Adblock**: Ghostery + custom multi-session adapter + upstream uBlock Origin lists (`net/adblock-build.ts`).
- **Signing & fuses**: macOS uses one CI self-signed cert (`MAC_CODESIGN_P12`) so mic/cam grants survive — never rotate. `EnableCookieEncryption` Win/Linux only (macOS cdhash triggers Keychain prompts). `RunAsNode`/`NodeOptions`/`NodeCliInspect`/`GrantFileProtocolExtraPrivileges` off; packaged exits on `--remote-debugging-port/pipe`.
- **Updates**: Win `electron-updater` + Ed25519 `.sig`; macOS `mac-update.ts` + Ed25519 `.sig` (Squirrel.Mac rejects ad-hoc); Linux notify-only.
- **Zero telemetry**: Never add pings, analytics, or crash reports.
- **PRs & security gate**: Concise `## What's New` (1 line or `none`), SSH-signed commits, squash-merge. `security-gate.yml` reads git objects only — never run PR code or let AI bypass maintainer sign-off.
