# Testing

## Unit vs E2E

Pick the cheapest layer that catches the bug:
- **Unit (`test/unit/*.test.ts`, `pnpm test`)**: Pure logic in Node (`node:test`, `node:assert/strict`) — parsers, importers, sidebar model, layout math, sync, shortcuts, settings.
- **E2E (`test/e2e/*.spec.ts`, `pnpm test:e2e`)**: Built Electron app via Playwright — views, windows, focus/keys, loads, menus, extensions, IPC. One E2E per user flow; edge cases go in unit tests.

`src/shared/` strip-types safety and banning `.only()` / `waitForTimeout()` in E2E are enforced by `test/unit/architecture.test.ts`.

## Rules

1. **Behavior names**: Plain-word user outcomes; no internal symbol names.
2. **Standalone, no cleanup**: Fresh fixtures/temp dirs per test (`useApp()` gives each E2E test a fresh app/profile). No `try/finally` cleanup or cross-test state.
3. **Observable waits**: Never sleep (`setTimeout`). Use Playwright assertions (`toBeVisible`, `toHaveText`) or `expect.poll(...)`. `dispatch()` updates main synchronously; wait for async effects (loads, files, menus, overlay).
4. **Non-occurrence**: Wait for the triggering step to complete before asserting nothing happened.
5. **Minimal faking**: Fake only OS dialogs, native menus, external opens, pointer drag, or a second computer via `test/e2e/app.ts`. Never stub YARC code.
6. **Platform skips**: Use top-level `test.skip(cond, 'reason')` or `{ skip: 'reason' }`, never early `return` or `process.exit(0)`.
7. **User locators & real keys**: Prefer role/label/text locators. Send shortcuts via `wc.sendInputEvent` (`pressInActiveTab`) — Playwright keys bypass `before-input-event`.
8. **Offline & zero retries**: Local `startServer` / `otherSite()` only. CI uses `retries: 0`; fix races instead of raising timeouts. Unit tests use `t.mock.timers` and injected clocks.

## E2E Harness

- `YARC_TEST=1` exposes untyped `globalThis.arcBrowser` (`state()`, `space()`, `dispatch()`) — grep `test/` on `Browser` renames.
- `useApp(env?)` provides `sidebar()`, `overlay()`, `pageWithUrl()`, `restart()` (same profile), `launchAnotherComputer()`, and a tiny adblock list.
- `useSharedApp(env?)` keeps one app and one window for the whole spec file; its tests run in order and a failed one skips the rest. Use it only where every test starts from whatever the one before left; a test that needs a new install (onboarding, the untouched first space, an empty history) must stay on `useApp()`.
- Linux runs 4 parallel Xvfb workers (`xvfb` required); Windows/macOS run serial locally and shard in CI. `warm-up.ts` pre-warms Electron.

```bash
pnpm build
pnpm exec playwright test test/e2e/tabs.spec.ts --repeat-each=5
pnpm exec playwright test -g "archive"
```
