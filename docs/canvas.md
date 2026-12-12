# Canvas: a freeform board with page captures (phase 1 and live view built)

Cross-platform freeform board + web captures (`src/main/features/canvas.ts`, `canvas-store.ts`, `capture-live.ts`, `src/renderer/src/canvas.tsx`). Phase 1 (MVP) and Phase 2a (live view) are built; Phases 2b (offscreen refresh, selector anchoring, memory guard), 3 (SVG/PDF/HTML export), and split-pane canvases are pending.

**Main/renderer split:** Main never writes board items directly; captures/quotes write to `inbox.json` + `images/`, and `canvas.tsx` places them on load/focus and saves back (preserving inbox images until consumed).

## 1. What Arc's Easels did

macOS-only freeform boards with shapes, text, images, static/live web captures (`Shift+Cmd+2`), and cloud share links (`arc.net/e/...`). Moodboards need tight element capture, full-resolution image saving, favicon+title source chip opening in Peek, snapping + grid arrangement.

## 2. The board: our own, not a library

Custom HTML/SVG pan-zoom board (`canvas.html`). Excalidraw 0.18.1 was rejected after prototyping: 25 MB bundled fonts, no custom HTML card elements (footers/live views desync during pan/zoom), CDN font requests hit UI CSP (~460 errors/launch), and text measurement ran before font load. `tldraw` was rejected for runtime license key + non-GPL license.

## 3. Region capture

1. Trigger (`Shift+Cmd+2`, Command Bar, camera icon) opens `{ kind: 'capture' }` overlay.
2. **Hover-to-pick** (isolated-world `document.elementsFromPoint(x, y)` preferring `img`, `video`, `canvas`, `figure`, or sized box; wheel/Up/Down walks parent/child) or **free drag** in CSS pixels.
3. Capture via `tab.wc.capturePage(rect)` at full Retina device pixels as PNG (never `stillOf` JPEG, which blurs text). Record `{ sourceUrl, title, favicon, viewport, rect, scroll, selector, offset }`.
4. **Add Image to Canvas:** Downloads via `session.fetch` (carries profile auth), keeps original raster bytes (`png`/`jpeg`/`webp`/`gif`/`avif`; **rejects SVG** to prevent scripts).
5. **Full-page capture (Phase 2):** Requires in-process `wc.debugger` CDP `Page.captureScreenshot` with `captureBeyondViewport: true` (unaffected by packaged `--remote-debugging-*` block). DRM video renders black.

## 4. Live captures

### 4.1 Live view (play)
Built (Phase 2a) in `src/main/features/capture-live.ts`:
- Window hosts `CanvasPage.stage` (plain `View` holding `canvas.html`) with child `WebContentsView`s (`LiveCapture`) above it. **macOS quirk:** web pages draw child views underneath and do not clip children, so main clips each live view to the intersection of card box and board rect (`canvasLive` IPC sends screen CSS coords, board rect, zoom, DPR).
- **Crop & input remapping:** Uses `webContents.debugger` `Emulation.setDeviceMetricsOverride` (`width`/`height` = `capture.viewport`, `viewport` = captured doc rect in device pixels, `scale` = boxWidth / rectWidth) so script-positioned layouts (`vclock.com`) do not reflow/undo CSS transforms. Scroll is locked at `capture.scroll` (wheel disabled). Every mouse event is intercepted in `before-mouse-event` and re-dispatched in page viewport CSS coordinates.
- Shows still until load+scroll+400ms settle. Hidden (view kept loaded) when `< 80x60` px, off-board, or canvas menu open; closed on pause, delete, or canvas hidden (`canvasShown` IPC).
- **Not yet built:** First-play prompt, cross-origin iframe click forwarding, still-swap during pan/drag/selection/toolbar overlap, closing offscreen/tiny views, memory guard (`getSystemMemoryInfo` / `app.getAppMetrics`), unmute, `Cmd+R` reload, saving pause still.

### 4.2 Refresh (hidden load)
Planned (`capture-refresher.ts`): detached `WebContentsView` (`offscreen: true`, `backgroundThrottling: false`, sandboxed, no preload, muted), sized to `capture.viewport`, queue max 2 concurrent / 20s timeout, settle 500ms after `did-finish-load`, `capturePage(rect)`.

### 4.3 Anchoring: coordinates or a CSS selector
Planned: capture-time isolated script picks smallest bounding element and builds selector (`id` -> `data-testid`/`aria-label` -> `nth-of-type` from nearest stable id) + offset. At refresh/play, use selector if unique match is within +-30% size; else fall back to coordinates and flag "may have moved".

### 4.4 Privacy of loading pages from a canvas
Live/refresh loads use profile cookies (mutates "last seen", unread counts, trackers):
- Opt-in per capture on first play; **disabled in Incognito**.
- Warn if URL contains one-time token patterns (`token=`, `code=`, `magic`, `otp`).
- **Guards:** Deny permission prompts, cancel downloads, suppress `beforeunload`, block non-`http(s)` navigation. Refresh views also deny new windows/dialogs; live views open cross-page links in Peek and `window.open` as tabs.
- **Auth loss:** Redirect to another host shows "Sign in needed" + retains old still.
- **Exports:** Static images only; never execute live loads.

### 4.5 When pages load
Paused captures never auto-load. Playing captures load only while canvas is visible and card is on-screen (`Cmd+R` reloads all playing cards). Skip background refresh if `< 5 min` old, offline, or on low-power mode.

## 5. Storage, sidebar item and import

### 5.1 Files, not state.json
Stored outside `state.json` under `Profiles/<profileId>/Canvases/<canvasId>/`:
- `canvas.json` (atomic temp + fsync + rename, debounced 1s + on close), `inbox.json`, `images/<sha256>.png` (content-addressed dedupe; GC orphans on save if not in `inbox.json`).
- Deleting moves folder to `Canvases/.trash/`. Moving canvas across Spaces in different profiles moves its folder (cookies change). Incognito canvases excluded.

### 5.2 A new sidebar item kind
`PinnedCanvas` (`kind: 'canvas'`, `id`, `name`, `lastActive`) lives in `Space.pinned` (never Today, which auto-archives). Rendered in dedicated `canvas.html` `WebContentsView` with `ui.js` preload (`yarc://ui/`). Single-window ownership applies like tabs (`docs/multi-window.md`).

### 5.3 Importing Arc's Easels: from Arc's own export
`StorableSidebar.json` stores only `easelID`, `title`, `creatorID`, `shareStatus`, `timeLastActiveAt` (content lived on Firestore). Arc's Library **Export all Easels** writes `<Easel>/easel.json` + `images/`.
- `easel.json`: `palette`, `objects[]` with `frame` (`x, y, width, height` as fractions of 1000pt width -> `1 pt = 1 px`), `zIndex`, and `content.type`: `text` (`fontFamily`, `paragraphStyle`: `ultra`=80, `h0`=60, `h1`=44, `h2`=24, `body`=15-18), `richText` (formatting dropped, links kept), `shape` (`rectangle`, `circle`, `arrow`, `freehand` `points[]`), `image`, `webCard` (`url`, `title`, `image.src`, `favicon.src`), `browser` (`url`), `link`.

## 6. Sharing: none, everything stays local
No server/cloud share. Phase 1 supports PNG export/copy (2x); Phase 3 adds static SVG (with `<a href>` wrappers), PDF (`printToPDF`), and single-file pan/zoom HTML.

## 7. Name
Named **Canvas** / **Capture** (avoids Arc's "Easel" trademark).

## 8. Phased plan
Phase 1 + Phase 2a built. Remaining: Phase 2b (live guards, offscreen refresh, anchoring, memory guard, full-page CDP), Phase 3 (SVG/PDF/HTML export), and Phase 9.4 step 3 (split pane).

## 9. Notes on the board

### 9.1 Decisions
- Quotes ("Add Selection to Canvas", isolated-world read, max 5,000 chars) and notes reuse `TextItem` with `wrapWidth?: number`, `card?: boolean`, `source?: CaptureSource` (older builds ignore unknown fields safely).
- Plain text only; non-edit view renders line prefixes (`- `/` * `, `[ ] `/`[x] `, `# `, clickable `Cmd+click` URLs -> Peek). Built in `src/shared/canvas-notes.ts`.
- Built (2026-11-25): `Cmd+F` in-canvas text search (`CANVAS_FIND_OPS`, `canvas-find.ts` — excludes card footers/images), command bar canvas hits, per-board light/dark `appearance`, dot grid.
- Spellcheck stays off in `uiWebPreferences` (Windows downloads Google dictionaries).

## 10. A canvas in a split pane
Planned design (~2.5 weeks): allow `SplitPane.itemId` to reference a `PinnedCanvas` (max 1 canvas per split; **min width 360px** for toolbar/style bar).
- Fix `selectedIn`/`splitsIn` in `window-state.ts` (currently drops canvas IDs because `spaceItems` filters tabs only).
- Cut toolbar rects out of live-card clip region so live views cannot draw over narrow pane toolbars.
- Page commands (`Cmd+R`, `Cmd+[`/`]`, `Cmd+L`) forward to partner tab when canvas pane focused; Capture / Add Selection targets partner canvas in center of viewport.
- Second window `Mirror`/`lend()` swaps canvas `stage` for still (live cards hidden); disallowed in Incognito.
