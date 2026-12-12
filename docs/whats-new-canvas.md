# What's New as a canvas

Built design (2026-11-26/27): per-big-feature hand-crafted boards replace a generated wall-of-notes board. Minor releases without a spotlight stay a changelog list.

- **Storage & wiring:** `src/main/features/boards/<spotlight id>.json` (`CanvasScene`) registered in `BOARDS` (`src/main/features/whats-new-boards.ts`).
- **Launch & UI behavior:** Unseen spotlight opens the What's New card once at launch (board never auto-opens); otherwise a dismissible **What's New** pill sits above the bottom bar (below *Restart to Update* priority). Hovering the pill lists available boards (`AppState.whatsNew.boards`). Card provides **Try It on a Canvas** (`openBoard`).
- **Ephemeral lifecycle:** Opened board is a `PinnedCanvas` marked `temporary`: `Cmd+W` deletes it, next launch purges unkept temporary boards, and **Keep This Canvas** clears the mark.
- **Non-release builds:** Show newest changelog version built via `node scripts/changelog.mjs`.

## Making a board

1. **Gate:** Only add a board when a feature has visual mechanics to demonstrate or try; policy statements keep a spotlight card only.
2. **Narrative:** One idea per board, playing the feature end-to-end once rather than repeating spotlight copy or drawing abstract node-arrow graphs.
3. **Required structure (`<spotlight id>.json`):**
   - **Title + underline + 1-line summary:** Use ink text on tinted boards (`background: "purple"` etc.); grey/purple text washes out.
   - **Hero wide card (`spotlight-<id>`):** Reuse `spotlight-pictures.tsx` with `@container (min-width: 640px)` in `spotlights.css` for wide layout; ~12s single-loop animation (`hs-readable`, `hs-sealed`, `hs-opened`), static final state under `prefers-reduced-motion`. Only this card animates.
   - **Up to 3 static sub-cards (`spotlight-<id>-<part>` in `PICTURES`):** How to enable, options, security/privacy promise—styled in matching palette, no inter-card arrows or flourishes. Plain notes (`card: true`) are only for note-centric features (`canvas-notes`).
   - **Action button:** Embed `<button style="pointer-events: auto">` calling `arc.canvasSpotlightAction(<command>)` inside the how-to card. Main restricts execution (`runSpotlightAction` in `src/main/features/canvas.ts`) to commands declared by a spotlight because pasted/imported scenes are untrusted.
   - **Releases live card (mandatory):** File id `releases-still` (`src/main/features/whats-new-releases.png`) playing `https://github.com/yenebeb/yarc/releases` on user `[play]` click (`docs/canvas.md` 4.4). Its white frame draws 6px outside its box, so inset coordinates by 6px to align.
4. **Visual check (loop start + end):** `pnpm build`, then `node scripts/board-preview.mjs <id> --save-sizes` (writes measured text bounds into JSON) and `--wait=9300`. Verify zero overlap/clipping and a compact rectangular bounding box (boards have no `view` and auto-fit to window).
5. **Unit gate:** `pnpm test` (`test/unit/whats-new-boards.test.ts` checks renderability, non-overlap, viewport fit, image existence, and releases card presence). Include both preview screenshots in the PR.

## 1. Notification & escalation rules

- Only triggers on launch after quit-update; unseen big feature auto-opens card at most once per day (`whatsNewShownAt`, `WHATS_NEW_OPENS_EVERY`).
- Changelog accumulates since `whatsNewSeenVersion`. Spotlights mark seen when shown, not when queued. Incognito never shows What's New.
- The 7-day *UpdateReady* relaunch card remains separate (shows next version notes fetched from release, not bundled assets).

## 2. Live releases card constraints

- Needs an `http(s)` URL (`isLiveCard`); paused by default so zero unsolicited network requests occur before user presses play (uses profile cookies).
- Cropped by coordinates (no selector anchoring yet); GitHub layout changes fail soft to shifted crop and require recapturing `whats-new-releases.png`.
- `action` items are restricted to built-in boards (`isBoardItem` rejects them from disk/import/paste, and Keep a Copy strips them).
