# Why Electron

Electron 45 (Chromium 156 + Node.js) gives YARC real Chromium compatibility (Google sign-in, SSO), Chrome Web Store per-profile extensions, and React UI across macOS/Windows/Linux without maintaining a Chromium fork.

## Tradeoffs

- **Security cadence:** Electron ships Chromium/V8 zero-day patches within 1-2 days of Chrome; YARC auto-merges and releases a day after Electron ([how](electron-notes.md#6-security-updates-from-an-electron-release-to-users)).
- **No Widevine DRM:** Stock Electron lacks Widevine (no Netflix/Disney+/Spotify web). Castlabs' fork trails Electron security releases, so it is not used.
- **Extension API gaps:** Electron's `declarativeNetRequest` ignores bundled static rulesets, so YARC implements its own DNR engine for MV3 blockers (uBlock Origin Lite). MV2 is unsupported.
- **No Chrome Sync:** Restricted by Google to Chrome; YARC imports local Chrome data and runs its own sync.
- **Engine lag:** Electron bumps Chromium majors roughly every 8 weeks (e.g. Chromium 156 vs Chrome 158 on 2026-11-21); security patches do not wait.

## Memory, measured

Windows 11 private working set sum (2026-11-21), ad-block off, 8 identical pages vs 0 tabs ("Bare Electron" = minimal `WebContentsView` host):

| Browser | 8 pages | No tabs |
| --- | ---: | ---: |
| Chrome 158 | 746 MB | 122 MB |
| Bare Electron 45 | 734 MB | 63 MB |
| YARC | 844 MB | 123 MB |

YARC overhead (~110 MB total): sidebar/overlay ~40-50 MB, main process ~40 MB (ad-block engine ~17 MB), page preloads ~15-20 MB. Moving filter-list parsing out of main into an ephemeral child process dropped main JS heap from 98 MB to 18 MB and no-tabs total from 143 MB to 123 MB (8-page figure predates that change).

### Measurement pitfalls

- Disconnect CDP/Playwright before sampling (active DevTools prevents background tab trimming).
- Verify page titles (Reddit served bot-gate pages under remote debugging, skewing Electron +100 MB).
- Keep windows uncovered (Chromium trims occluded windows).
