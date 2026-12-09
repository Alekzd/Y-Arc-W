# Electron implementation notes

Stack: **Electron 45.2.x+** (Chromium 156, Node 24.22.x, V8 15.6), TypeScript, `WebContentsView` inside `BaseWindow`, persistent partitions (`persist:profile-<id>`).

## 1. electron-chrome-extensions@4.10.0

- **License (MIT since 4.10.0):** Removed `license` option (4.0-4.9 required `'GPL-3.0'`); passing `license` in `ChromeExtensionOptions` is a TS excess-property error.
- **API notes:** Accepts `BaseWindow` + `WebContentsView`. Static only: `ElectronChromeExtensions.fromSession(ses)` and `handleCRXProtocol(ses)` (instance call throws). Emit `'tab-updated'` on `webContents` for custom `chrome.tabs.onUpdated` props. Named export: `setSessionPartitionResolver`.
- **Multi-session:** One instance per session (module `WeakMap` throws on duplicates; `addTab`/`removeTab`/`selectTab` throw on session mismatch).
- **Sandbox & Electron 45 preloads:** Sandbox MUST stay on (`sandbox: false` / `--no-sandbox` blocks `crx-mv3-preload` service-worker preloads). Persistent sessions only (`temp` partitions load no extensions). Electron 45 dropped `require('events'|'timers'|'url')`, `Buffer`, `setImmediate` from sandboxed preloads—bundle with esbuild/Vite without Node shims.
- **`<browser-action-list>`:** Needs (1) UI preload calling `injectBrowserAction()` gated to UI origin, (2) `ElectronChromeExtensions.handleCRXProtocol(uiSession)`, (3) `<browser-action-list partition="persist:..." tab="<wc.id>" alignment="bottom left">` (`partition`, `tab`, `alignment` are observed).
- **Preload packaging:** Resolved via `createRequire(__dirname).resolve('electron-chrome-extensions/preload')` and `'electron-chrome-web-store/preload'`; keep `node_modules` in asar or copy `.preload.js`.
- **DNR & API gaps:** Electron 45 `chrome.declarativeNetRequest` stores dynamic rules but **ignores manifest static rulesets** (`getEnabledRulesets()` returns `[]`), breaking uBlock Origin Lite. YARC replaces it via `src/preload/extension-dnr.ts` (registered before library freezes `chrome`) + `src/main/net/declarative-net-request.ts`. `session.webRequest` overrides `chrome.webRequest` (1 listener/event/session). Unsupported: `chrome.commands`, `tabs.move/duplicate/discard/captureVisibleTab`, `action.enable/disable`, `contextMenus.update`, `chrome.identity`; `storage.sync` -> local.

## 2. electron-chrome-web-store@0.13.0

- **Per-profile `extensionsPath` mandatory:** Defaults to shared `userData/Extensions`; always set `Profiles/<id>/Extensions` so profiles stay isolated.
- **Multi-profile `autoUpdate` bug:** `lastUpdateCheck` is a module-global 3h throttle + 1h idle check, starving secondary profiles. Set `autoUpdate: false` and run own scheduler calling `updateExtensions(ses)` per profile (hits `clients2.google.com/service/update2/crx`; requires `manifest.key` + `update_url`).
- **Electron 45 deprecation:** Use `ses.extensions.loadExtension` / `getAllExtensions` / `removeExtension` (deprecated `session.loadExtension` logs warnings). Store preload spoofs macOS Chrome UA on `chromewebstore.google.com` and uses `app.name` for "Add to <AppName>"; MV3 minimum by default (`minimumManifestVersion: 3`).

## 3. Google sign-in (accounts.google.com) in 2026

- **Fingerprint reality (Electron 45):** Sends **no `Sec-CH-UA*` HTTP headers**; `navigator.userAgentData.brands` lists `Chromium` only (no `"Google Chrome"`). Stripping `Electron/<ver>` produces an inconsistent fingerprint and triggers `/v3/signin/rejected`.
- **Working rule (`src/main/core/useragent.ts`):** **Keep `Electron/<ver>`**; strip only `<AppName>/<ver>` in `app.userAgentFallback` and `ses.setUserAgent(...)` **before** creating any `WebContentsView` (`session.setUserAgent` does not retroactively update existing tabs). Never forge client hints, never launch with `--remote-debugging-port` (sets `navigator.webdriver`), and allow `window.open` (`action: 'allow'`) so Google Identity Services popups retain `window.opener.postMessage`.
- **Microsoft Teams exception (`CHROME_UA_HOSTS`):** Teams servers treat `Electron/` in UA as the Teams desktop client, redirecting `/meet/` links to desktop-only `/statics/evergreen-assets/...` (blank 404) and stalling `/v2/` on load. `teams.microsoft.com`, `teams.live.com`, `teams.cloud.microsoft` require stripping `Electron/` in **both** `navigator.userAgent` (`did-start-navigation` -> `wc.setUserAgent`) AND request headers (`session.webRequest.onBeforeSendHeaders` filtered to those hosts).
- **`createWindow` UA bug (Electron 45.3.3):** Renderer-initiated `window.open` navigations ignore `did-start-navigation` `wc.setUserAgent` for `navigator.userAgent` because Chromium only applies the override on entries marked by `loadURL`. `setWindowOpenHandler` (`src/main/core/tab.ts`) denies tab opens to `CHROME_UA_HOSTS` and re-opens via `loadURL` (sized popups with features keep `action: 'allow'` for `window.opener`).
- **CDP `Emulation.setUserAgentOverride`:** Updates `navigator.userAgentData` without setting `navigator.webdriver`, but still sends zero `Sec-CH-UA` headers and locks out DevTools. Avoid.
- **FedCM disabled (`src/main/index.ts`):** `app.commandLine.appendSwitch('disable-blink-features', 'FedCm')` hides `IdentityCredential` because Electron has no native account chooser; without this, Google Sign-In libraries stall on "Prompt dismissed" instead of opening their popup.

## 4. Chrome Sync: not available (blocker for "use my Google bookmarks and history")

Restricted to Google Chrome since 2021-03-15 (`components/sync` is also absent from Electron). Alternatives: import local Chrome `Bookmarks` JSON and temp-copied `History` SQLite via `node:sqlite`; passwords cannot be practically imported (DPAPI/app-bound encryption on Win, Keychain on macOS — require CSV export).

## 5. Packaging (electron-builder 26.18.x), default browser, CI, `node:sqlite`

- **`node:sqlite`:** Unflagged in Electron 45 (Node 24.22.x, SQLite 3.53.4, RC). Use `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;`. Synchronous (offload bulk queries to `utilityProcess`); unavailable in sandboxed renderers/preloads. Replaces `better-sqlite3` and native rebuilds.
- **Electron 42-45 shifts:** 42+ dropped postinstall binary download (`ELECTRON_SKIP_BINARY_DOWNLOAD` gone; `npx install-electron --no` prefetches). 44 dropped **macOS 12** (min 13.0) and **Win ia32**. 45 deprecated sync `safeStorage.*` (use `*Async`, removed in 46).
- **macOS `identity: "-"` (`electron-builder.yml`):** Leaving `identity` unset in 26.18 without a cert **skips signing**; unsigned arm64 fails Gatekeeper with *"is damaged and can't be opened"* (no *Open Anyway*). Keep `identity: "-"`, `hardenedRuntime: false`, CI `CSC_IDENTITY_AUTO_DISCOVERY: "false"`.
- **Windows default browser (`build/installer.nsh`):** NSIS `fileAssociations` skips `protocols` and `StartMenuInternet`/`RegisteredApplications`; `installer.nsh` registers HKCU `ArcShell{URL,HTML}`, `StartMenuInternet\ArcShell\Capabilities`, `RegisteredApplications`, + `SHChangeNotify`. **Never** call `app.setAsDefaultProtocolClient('http')` on Win (clobbers `HKCU\Software\Classes\http` and ignores `UserChoice` hash); open `ms-settings:defaultapps?registeredAppUser=YARC`. macOS uses `app.setAsDefaultProtocolClient('http'/'https')`.
- **Unsigned installs:** macOS 15+ removed Control-click > Open; use `Privacy & Security > Open Anyway` (~1h window) or `xattr -dr com.apple.quarantine`. Windows shows SmartScreen.

## 6. Security updates: from an Electron release to users

Chromium/V8 zero-days ship as Electron patch releases often **without GHSAs** (Dependabot security alerts miss them).
1. Dependabot (`.github/dependabot.yml`) checks npm daily (`electron` in its own group) with a 1-day `cooldown` matching pnpm's `minimumReleaseAge` (sooner fails CI with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`).
2. `ci.yml` runs `check` + `e2e` on Ubuntu, Windows, macOS.
3. `.github/workflows/dependabot-automerge.yml` auto-squashes Dependabot patch/minor PRs (`electron` PRs get `release:now` and explicitly dispatch `release.yml` because `GITHUB_TOKEN` pushes do not trigger workflows). Non-Electron bumps get `release:skip`. Majors wait for manual merge (blocks subsequent patches until merged).
4. `release.yml` publishes installers, Ed25519 `.sig` files, and `release.json` (`{ "electron": "<version>" }`).
5. App updater (`updater.ts`, 1h poll): Windows (`electron-updater`) and macOS (`mac-update.ts`) verify Ed25519 signatures (`update-signature.ts`) before staging. Relaunch card (`update-escalation.ts`, persisted in `state.json` `waitingUpdate`) escalates after **1 day** if `release.json` bumped Electron, else **7 days**; *Later* snoozes 1 day. Once staged, newer releases wait until restart. Linux shows notice + manual AppImage link.

## 7. macOS self-update without a Developer ID

Squirrel.Mac refuses ad-hoc/self-signed builds whose designated requirement changes or fails trust checks. `src/main/update/mac-update.ts`:
1. Fetches zip + `.sig` via **Node `fetch`** (NOT Chromium download manager, avoiding `com.apple.quarantine`), unpacks with `ditto -x -k --noqtn` (preserves 14 framework symlinks; zero second *Open Anyway*).
2. Verifies Ed25519 signature over `arc-shell-update\n<zip name>\n<sha512 hex>\n` (`scripts/sign-update.mts`, `MAC_UPDATE_SIGNING_KEY`).
3. Verifies bundle ID, `CFBundleShortVersionString`, and `codesign --verify --deep --strict`.
4. Swaps in `will-quit` (never earlier, or spawned helper processes mismatch the running binary) via two renames with rollback (`Update/replaced.app`). Next launch removes `Update/` with **`/bin/rm -rf`** (Electron's patched `fs.rm` treats `app.asar` as a directory and fails). Falls back to DMG notice if `/Applications` is read-only or app is translocated.

## 8. Cookie encryption: Windows and Linux only

`scripts/after-pack.mjs` enables the `EnableCookieEncryption` fuse (`v10` `encrypted_value`) on **Windows and Linux only** (`electronFuses` in `electron-builder.yml` is global and cannot exclude `darwin`).
- **Windows:** Random key in `Local State` (`os_crypt.encrypted_key`) wrapped by DPAPI (survives NSIS updates and app renames).
- **Linux:** Secret Service (GNOME Keyring/KWallet), else fixed fallback key.
- **Why OFF on macOS:** Chromium stores key in login keychain `<app name> Safe Storage`. Since macOS 10.12, keychain ACL partitions bind non-Apple-signed binaries by **`cdhash`** (`ACL partition mismatch` even with a stable self-signed cert!), prompting for the login keychain password after **every update** (*Deny* logs out everywhere). `--use-mock-keychain` uses a fixed key; `safeStorage` shares this limitation so `saved-key.ts` and `session-cookies.ts` skip encryption on macOS (mode `0600`). **Never rename the macOS app once the fuse is enabled** without migrating `<app name> Safe Storage`.
- **TCC vs Keychain:** Camera/mic TCC grants check designated requirement (not keychain partition), so self-signed releases keep mic/cam grants across updates. Screen Recording uses YARC's picker (`core/share-picker.ts`) because Electron 45's `useSystemPicker` re-prompts whenever Meet restarts capture (fixed in Electron 46).

## 9. macOS release signing with one self-signed certificate

`scripts/mac-sign.mjs` + `scripts/import-mac-certificate.sh` sign releases with one long-lived (7300d) self-signed cert (`MAC_CODESIGN_P12` / `MAC_CODESIGN_P12_PASSWORD`), yielding stable designated requirement `identifier "org.arcshell.browser" and certificate leaf = H"<SHA-1>"` so TCC mic/cam permissions survive updates.
- `electron-builder.yml` keeps `identity: "-"` (otherwise electron-builder skips non-Apple-trusted certs); hook substitutes `MAC_CODESIGN_IDENTITY` via `@electron/osx-sign` `signAsync`, falling back to ad-hoc if secret is absent.
- CI imports `.p12` into a temporary keychain **and adds it to the user search list** (`codesign --keychain` alone fails with "no identity found"). Generate `.p12` with macOS `/usr/bin/openssl` (LibreSSL; OpenSSL 3 needs `-legacy`).
- **Never rotate or omit this certificate:** changing leaf hash forces every Mac to re-grant camera/mic permissions. Still triggers Gatekeeper *Open Anyway* on first launch.

## 10. Logins across a restart: session cookies

Electron never flushes session cookies (no `Expires`/`Max-Age`) to the `Cookies` SQLite DB (breaking Entra `ESTSAUTH`, SSO, banks), whereas persistent cookies flush every ~30s and on quit.
- **Fix (`src/main/core/session-cookies.ts`):** Mirrors `session.cookies` `changed` events per non-incognito profile to `Profiles/<id>/session-cookies.json` (mode `0600`, `safeStorage` on Win/Linux, plain on macOS) debounced 2s + synchronous flush in `before-quit`.
- `Browser.restoreSessions()` restores via `cookies.set` before opening windows (1s timeout cap). Host-only cookies omit `domain` to preserve `__Host-` validity; CHIPS partition keys are not exposed by Electron's `Cookie` API (restored unpartitioned). `sessionStorage` is not restored (MSAL re-auths silently from restored IdP cookies).

## 11. Everyday extensions

Verified on Windows 11 / Electron 45.5.0: uBlock Origin Lite (via YARC DNR), Dark Reader, Bitwarden, 1Password (macOS desktop unlock works; Windows desktop rejects unsigned per-user `YARC.exe` with `BrowserVerificationFailed`—extension standalone login works).
- **Native messaging patches (`patches/electron-chrome-extensions.patch`):** Resolve relative Windows `"path"` against manifest dir; frame multi-chunk `data` events using UTF-8 byte lengths (was UTF-16 char length); terminate `sendNativeMessage` hosts after reply.
- **Quirks:** `chrome.alarms`, `offscreen`, `idle`, `storage.session`/`managed` work (`privacy.services.*.get()` returns empty; unknown permission warnings harmless). `windows.getCurrent()` returns `null` from SW until a tab is registered. Playwright suppresses `preferred-size-changed`, hiding extension `PopupView`s during automated runs. Keep Windows extension file paths under 260 chars (`Could not load icon` error).
