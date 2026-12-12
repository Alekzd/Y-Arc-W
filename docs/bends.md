# Bends: restyle and rewire any site (built)

Per-site appearance/CSS/JS modifications (YARC's equivalent of Arc Boosts). Built across all four phases (2026-11-30).

## 1. What Arc's Boosts did

- Scoped to one exact host (`hostPattern` — no path, wildcard, or list); multiple Boosts allowed, one active.
- Capabilities: 4x5 color matrix + forced light/dark scheme (not CSS; whole-page matrix tinted photos/videos), 20 hardcoded macOS system fonts, letter case CSS, per-host zoom factor, zaps (`selector { display: none !important }`), custom CSS, and JS.
- Stored on Arc's server (offline cache on Mac only; Windows never had Boosts). Pre-2023 Boosts were unpacked extensions (`manifest.json`, `content.js`, `styles.css`, `boost.config.json`).
- **CVE-2024-45489 lesson:** Server bug let attackers push JS Boosts to victims' browsers; Arc subsequently disabled shared scripts by default across devices.

## 2. What a Bend is

Schema (`src/shared/bends.ts`, validated/canonicalized by `validBend` so key order never causes sync churn):
- **Core fields:** `bend: 1`, `id` (UUID), `name`, `by`, `on`, `order` (per-page stacking order, synced inside the Bend), `sites` (uses `src/shared/link-routes.ts`: host covers subdomains, host+path covers subpaths, `*` = all), `network` (allowed CSS remote hosts; `*` for local/Arc-imported Bends, `[]` for imported files).
- **`when`:** `spaces` (sync space IDs — empty = all Spaces; never names), `appearance` (`any`|`light`|`dark`), `frames` (retained in schema, ignored at runtime), `incognito` (boolean; incognito reads main library read-only).
- **`look`:** `appearance`, `wash` (`{ main, second, amount, flip, sparePhotos, follow? }`), `brightness`, `contrast`, `font` (`{ family, fallbacks }`), `zoom`, `case` (`none`|`lowercase`|`uppercase`|`capitalize`).
- **`zaps`:** `{ selector, mode: 'hide'|'blur'|'dim', label, anchors: { role, text, ... } }[]` (anchors enable re-picking when selectors break).
- **`css` & `script`:** `{ code, runAt: 'start'|'ready'|'idle', on }`. Max length: 512,000 chars each (oversized edits rejected whole, never truncated).
- **`from`:** `{ arc, wheel }` retains Boost ID for idempotent re-import and original wheel params.
- **Disk layout (`core/bend-store.ts`):** `Bends/<id>/bend.json`, `style.css`, `script.js` via `writeFileAtomic`. Keeps last 20 versions (snapshotted on editor close, sync, import, or revert — not per keystroke). Machine-local state (`Bends/local.json`): script-run approvals, missing zap timestamps, failure counts.

## 3. Bringing Boosts over

`src/main/importers/arc-boosts.ts` (read-only LevelDB/snappy/protobuf reader, 0 deps) + `src/main/importers/boost-to-bend.ts`. Reads `~/Library/Application Support/firestore/Arc/bcny-arc-server/main/` (key layout in `docs/arc-data-format.md` section 7b). Checks block CRC32C and skips corrupt blocks (Arc may be writing concurrently); reads all `.ldb`/`.log` by highest sequence number instead of `MANIFEST`. Never queries Arc servers. Under `YARC_TEST`, reads `YARC_ARC_BOOSTS` only.

- **Boost fields (text unless noted):** `hostPattern`, `title`, `author`, `type` (`edited`|`installed`), `isActive` (`"true"`/`"false"`), `createdDate`/`lastModified` (ISO UTC), `featuresUsed` (list), `forkedFromBoostID`, `forkedFromSnapshotID`, `creatorID` (ignored), `data` (JSON).
- **`data` JSON:** `zaps` (selectors), `css`, `js`, `font.family`, `textTransform`, `textZoom.level`, `colorScheme.colorWheelDriven._0` (`primaryHueDegrees`, `primarySaturation`, `secondaryHueOffset` default 45, `invertLightness`, `baseAppearance`, `advancedSettings`), or `themeDriven` (mapped to `look.wash.follow`, untested).
- **Mapping notes:** Wheel maps to `look.wash` at `amount: 0.6` with `sparePhotos: true` (Arc tinted photos; users complained). `FONTS` (`src/shared/bends.ts`) supplies 27 macOS font cross-platform fallback lists. `--arc-palette-*` CSS vars kept unchanged and populated from Space colors (exact var names unverified). Pre-2023 extension zips (`manifest.json`, `content.js`, `styles.css`, `boost.config.json`) import via `features/zip-files.ts` (max 100 files, inflate size guarded; rejects `exclude_matches`, globs, or multi-site scripts). **Scripts always arrive off.**

## 4. How a Bend reaches a page

1. **Lookup & early CSS (`core/page-bends.ts`, `preload/bends.ts`):** Top frame synchronously requests `PAGE_IPC.bends` before first paint; main verifies frame URL against Chromium's actual URL (ignoring `#hash`). Inserts combined user-origin stylesheet (zaps -> look -> CSS) so there is zero unstyled flash; live edits swap via `insertCSS` then `removeInsertedCSS`.
2. **Subframes excluded:** Electron only injects frame preloads with `nodeIntegrationInSubFrames`, which YARC's lint rule forbids. `when.frames` is a no-op (`test/e2e/bend-walls.spec.ts` asserts isolation). Page-root `wash` filter still visually covers frames.
3. **Zoom & color scheme (`core/page-devtools.ts`):** Zoom writes Chromium's per-host zoom on load and reverts when unbent. Forced light/dark uses CDP `Emulation` (`prefers-color-scheme`), which detaches when DevTools opens and re-applies on close (re-apply untested).
4. **Wash formula (`src/shared/bend-wash.ts`):** SVG `feColorMatrix` data URL on root element (folds brightness/contrast). `sparePhotos` applies inverse matrix to `img, video, canvas` — **not `picture`** (its `img` already gets it; applying to both double-inverts). At `amount: 1`, matrix is singular (non-invertible) so photos stay washed; values clamped at `[0,1]` before inverse also clip highlights under strong washes.
5. **Scripts & isolated worlds:** 1,000 dedicated isolated world IDs (1 per scripted Bend; >1,000 scripted Bends skips excess). Pending `ready`/`idle` scripts abort if disabled/deleted. Errors/logs read via tab console by source name. Three consecutive load throws auto-pause the script (`PAGE_IPC.bendRan` validated against Bends served to that page). Fixed picker script: `zapTargetAt` in `core/page-scripts.ts`.

### Four-wall security model (`test/e2e/bend-walls.spec.ts`)

User Bend scripts are the sole exception to YARC's "fixed scripts only" rule (`yarc-code-from-strings` lint + `architecture.test.ts`). Enforced by 4 tested walls:
1. **Sandboxed renderer:** No Node (`require`/`process` undefined).
2. **Per-Bend isolated world:** Isolated from preload (`ipcRenderer`), YARC page scripts, extensions, other Bends, and site JS variables (DOM only).
3. **Zero YARC surface:** No `window.arc` or IPC; `PAGE_IPC.bends` only callable by preload and validates caller frame URL.
4. **Privileged-origin block:** `core/page-bends.ts` hard-blocks `yarc://`, extension pages, DevTools, and Chrome Web Store regardless of `sites: ["*"]`.

## 5. The screens

- Address-bar Bend icon opens popover (`Hold to See Original`, `Reload Without Bends`, toggles).
- Floating 320px editor (`BendEditor.tsx`, widens to 560px on Code) has its own bounded `WebContentsView` so underlying page stays clickable (expands only during element picking). Tabs: Look, Zap, Code, When.
- Edits debounce at 40ms, flushing before any command, sending partial diffs so concurrent sync updates are not clobbered.
- Script toggle exists **only** inside Code tab above full script source (Library, popover, review sheet cannot enable scripts).
- Incognito is read-only (lists Bends, allows Reload Without Bends).

## 6. Sharing and safety

- **File-only sharing (`src/shared/bend-formats.ts`):** Supports `.bend` (strips `id`, `spaces`, `from`, local switches; unknown keys dropped), `.user.css` (1 Bend per `@-moz-document` site set; drops `regexp()`), `.user.js` (drops `@exclude`/`@exclude-match`/regex/mid-host wildcards; no `GM_*`), and `site##selector` (max 50 sites x 500 zaps; drops `~site` exclusions, `:has-text()`, scriptlets). Export `.user.css` omits wash/zoom.
- **Review sheet guards:** Lists all target sites; refuses TLD-wide rules (`com`, `co.uk`); max 20 queued; closing discards queue. Auto-downloaded `.bend` files show passive notice only (only user-initiated downloads or OS file-open launch the review sheet).
- **Script scanner (`src/shared/bend-scan.ts`):** Static hint listing exfil sinks (`fetch`, `XHR`, `WebSocket`, `sendBeacon`, `src=`), input/cookie/storage/clipboard/eval patterns; non-authoritative, scripts always start off.
- **Script approval fingerprint:** Stored as hash of `(script.code, runAt, sites, when)`. Any external change via sync, file import, or version revert invalidates fingerprint and forces script **off**.
- **CSS network stripping (`src/shared/bend-network.ts`):** Shared/file Bends strip all remote `url()`/`@import` and even string literals naming external hosts (including CSS custom properties, because `image-set(var(--x))` turns strings into loads) unless host is explicitly allowed or matches page origin.
- **Open in Your Editor:** **Never** invokes OS default handler for `.js` (Windows Script Host would execute `script.js` unsandboxed); reveals file in folder on Win/Linux, opens text editor on macOS. Watches external saves for 30 minutes only, merging CSS and JS independently against last YARC write.
- **Sync:** Rides in `sidebar-map.ts` under `bend/<id>`. Deletions write `{ gone: true }` (never `null`, preventing pre-Bend clients from deleting Bends). See `docs/history-sync.md`.

## 7. Name
**Bends** (2026-11-29).

## 8. Plan
Phases 0-3 done (2026-11-30). Deferred: split-pane editor, subframes, Win `.bend` NSIS assoc, unconfirmed Firestore Boosts, visual restyler, CSS var editor, community repo.

## 9. Open questions for the maintainer
None open.

## 10. What is built, and how it was tested (2026-11-30)
- **Modules:** `src/shared/{bends,bend-wash,bend-network,bend-formats,bend-scan}.ts`, `src/main/importers/{arc-boosts,boost-to-bend}.ts`, `src/main/core/{bend-store,page-bends,page-scripts}.ts`, `src/preload/bends.ts`, `src/main/features/{bends,bend-screens,bend-files,bend-boosts}.ts`, `src/main/sync/sidebar-map.ts`, `src/renderer/src/panels/Bend*.tsx`.
- **Verified:** `pnpm test` + E2E (`bends`, `bend-walls`, `bends-sync`) + macOS Arc cache (6 Boosts -> 5 Bends).
- **Unverified:** Win/Linux font fallbacks & editor, Finder `.bend` launch, dark UI, side-by-side color match, heavy-page/many-script perf, `--arc-palette-*` names, DevTools-close color restore.
- **Test quirk / MCP:** E2E waits for UI render (Playwright outpaces broadcast). MCP `inspect` returns zap selectors + ancestors; `write_bend` writes Bends with scripts off (`docs/agents.md`).
