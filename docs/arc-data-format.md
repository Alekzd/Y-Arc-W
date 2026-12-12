# Arc data format: reference for the importer

Reverse-engineered from open-source Arc parsers/fixtures (Zen, Nook, Axo, Vane, arc-export, arc-export-windows, arc2zen, arcfolderarchiver). Synthetic test fixture: [`fixtures/StorableSidebar.sample.json`](fixtures/StorableSidebar.sample.json).

## 1. File locations

### 1.1 macOS
`~/Library/Application Support/Arc/`: `StorableSidebar.json`, `StorableArchiveItems.json` (likely), `StorableWindows.json`, `User Data/` (`Local State`, `Default/`, `Profile N/`). Keychain: generic password service `Arc Safe Storage`, account `Arc`.

### 1.2 Windows (MSIX/Store package)
Unpackaged apps must read physical `LocalCache` (`%LOCALAPPDATA%\Packages\TheBrowserCompany.Arc_<publisherHash>\LocalCache\Local\Arc\`). Prefer `TheBrowserCompany.Arc_ttt1ap7aakyb4`, else glob `TheBrowserCompany.Arc_*` with `StorableSidebar.json` or `User Data`, fallback `%LOCALAPPDATA%\Arc\`.

### 1.3 Path resolution
No `StorableSpaces.json` or `StorableProfiles.json`: spaces live in `StorableSidebar.json`, profile display names in `User Data/Local State` (`profile.info_cache`). Linux has no Arc.

## 2. StorableSidebar.json

### 2.1 Encoding convention: Swift `Codable`
1. **Flat alternating dicts:** `[k0, v0, k1, v1, ...]` on `spaces`, `items`, `topAppsContainerIDs`, `containerIDs`, `newContainerIDs`, `spaceModels`, `splitView.itemWidthFactors`. Step by 2, type-check (stray strings exist), prefer `obj.id` over key.
2. **Single-key enums:** `{"case": {}}` / `{"case": true}` (no payload), `{"case": {"_0": payload}}`. **Check key presence (`"case" in obj`), never compare values.**

### 2.2 Top level
`{ version: 1, sidebar: { containers: [ { global: {} }, { spaces, items, topAppsContainerIDs } ] }, sidebarSyncState?, firebaseSyncState? }`. Filter `containers` where `Array.isArray(c?.items)`; pick largest and merge extras (do not hardcode `[1]`).

### 2.3 Space object
- `id`: uppercase UUID or `"thebrowser.company.defaultPersonalSpaceID"` (default `"Personal"`, else `"Space N"`).
- `containerIDs`: flat pairs `"pinned"`/`"unpinned"` -> root ID (**order varies**; look up by role). Fallback `newContainerIDs` (`{"pinned": {}}`/`{"unpinned": {}}`).
- **Root caveat:** Both roots appear in `items` with `data.itemContainer.containerType.spaceItems = {"_0": spaceId}` — `containerType` does **not** distinguish pinned vs unpinned; only `containerIDs`/`newContainerIDs` does.
- `unpinned` = Today tabs. Space order = `spaces` pair order (prefer legacy `orderedSpaceIDs` if matching).

### 2.4 Profile descriptor -> Chromium profile directory
`{"default": true}` / `{}` / missing / `null` -> `"Default"`; `{"custom": {"_0": {"directoryBasename": "Profile 1", "machineID"?}}}` -> scan values for `directoryBasename`. Display name: `User Data/Local State` -> `profile.info_cache[<dir>].name`.

### 2.5 Favorites ("top apps")
`topAppsContainerIDs` maps `profileDescriptor -> containerItemId` (**per profile**, shared across its spaces). Fallback: scan `items` for `data.itemContainer.containerType.topApps` (`topApps._0` = descriptor, `{}` -> `Default`). Flatten nested folders/splits; dedupe URLs.

### 2.6 Item object (`items` values)
Fields: `id`, `parentID`, `childrenIds` (ordered), `title` (null|string), `createdAt` (Cocoa s), `data` (1 key):
- `tab`: `savedURL`, `savedTitle`, `timeLastActiveAt`, `savedMuteStatus`, `activeTabBeforeCreationID`, `referrerID`.
- `list`: folder (`item.title || "Untitled folder"`).
- `splitView`: `focusItemID`, `layoutOrientation`, `timeLastActiveAt`, `itemWidthFactors`, `customInfo`. Flatten children in order.
- `itemContainer`: `spaceItems` or `topApps`.
- `easel`: metadata only (`easelID`, `title`, `creatorID`, `shareStatus`, `timeLastActiveAt`; content lived on Arc servers; skip or match Easel export in `docs/canvas.md` section 5.3).
- `sharedObject`: `{ slug, sidebarData }` (skip or best-effort).
- **Titles:** `item.title` = user rename only; `savedTitle` = page title. Precedence: `nonEmpty(item.title) ?? nonEmpty(savedTitle) ?? url` (Zen reverses this and loses renames).
- **Ordering:** Follow `parent.childrenIds`, **never** `items` array order (shuffled!). Fallback to `parentID === id` only if `childrenIds` empty/missing.
- **URL filter:** `http:`, `https:`, `file:`, `ftp:` only (skip `arc://`, `chrome-extension://`, `""`).

### 2.7 Space icon
`customInfo.iconType`: `emoji_v2` (grapheme) -> `emoji` (`String.fromCodePoint(n)`) -> `icon` (61 camelCase Ionicons names) -> initial.

### 2.8 Space color / theme
`{ red, green, blue, alpha?, colorSpace: "extendedSRGB" }`: **values can be `< 0` or `> 1`** (clamp `[0, 1]` before `* 255`; ignore `alpha <= 0`). Accent = `primaryColorPalette.midTone` (fallback first bg color). Gradient (<=3 hex): `background.single._0.style.color._0` -> `blendedSingleColor._0.color` or `blendedGradient._0.{baseColors, overlayColors}` (modifiers `intensityFactor`, `noiseFactor`), fallback depth-first scan for `{red, green, blue}`.

### 2.9 Timestamps
Cocoa seconds since `2001-01-01T00:00:00Z`: `new Date(978_307_200_000 + s * 1000)` (if `s > 1e11`, treat as Unix ms).

### 2.10 Alternative and legacy layouts (cloud-sync mirrors)
Fallback only if `sidebar.containers` empty: `sidebarSyncState` (`items`/`spaceModels` wrapped in `{ value }`, `container.value.{orderedSpaceIDs, topAppsContainerID}`) and `firebaseSyncState.syncData` (`spaceModels`/`items`/`containerModels` wrapped in `{ value }`). Unwrap `v?.value ?? v`.

### 2.11 Known variants and defensive rules (summary)
- **Windows raw backslash bug:** Unescaped `C:\...` in `file:` URLs breaks `JSON.parse`; repair via `text.replace(/\\(?!["\\/bfnrtu])/g, "\\\\")` and retry (`\/` is valid JSON).
- Retry once after 250ms on concurrent-write parse failure; keep `visited` set + depth 32 cap; ignore orphan `childrenIds` and trailing unpaired keys.

## 3. StorableArchiveItems.json (Archive)
`{ items: [ { reason: "auto"|"manual", archivedAt, source: { space: { _0: spaceId } }, sidebarItem: ArcItemRaw } ] }` (accept flat pairs or object array). Import as history/recently-closed records, not tabs.

## 4. Chromium data (per profile, under `User Data/<dir>/`)
Copy SQLite files **plus `-journal`/`-wal` siblings** to a temp dir and open read-only (Arc locks them while running).
- **`Local State`:** `profile.info_cache[<dir>].name`, `profile.last_used`.
- **`History` (SQLite):** `urls(id, url, title, visit_count, typed_count, last_visit_time, hidden)` + `visits(id, url, visit_time, from_visit, transition, ...)`. **WebKit timestamps (µs since 1601-01-01 UTC) exceed `Number.MAX_SAFE_INTEGER` (`~1.34e16`)** — convert in SQL `(visit_time / 1000) - 11644473600000` or BigInt `Number(t / 1000n - 11_644_473_600_000n)`. Drop subframes (`(transition & 0xFF)` in `{3, 4}`).
- **`Bookmarks` & `AccountBookmarks` (JSON):** `roots.{bookmark_bar, other, synced}`. `date_added` is a string in WebKit µs (`BigInt`). Ignore `checksum`.

## 5. TypeScript types
Raw boundary types (`FlatPairs`, `SwiftEnum`, `ArcSpaceRaw`, `ArcItemRaw`, `StorableSidebarRaw`) narrow to `ArcImportResult { profiles, spaces, favoritesByProfile, archive, warnings }` in `src/main/importers/arc-sidebar.ts`.

## 6. Conversion algorithm
1. Read `StorableSidebar.json` defensively + `Local State`.
2. Index items from largest/merged `sidebar.containers` (fallback §2.10); collect profiles (`Default` ∪ `info_cache` ∪ space descriptors ∪ `topAppsContainerIDs`).
3. Walk `topAppsContainerIDs` (flatten, dedupe URL) -> `favoritesByProfile`; walk each space's `pinned` and `unpinned` (flattened) trees in `childrenIds` order (depth <= 32, visited set, Cocoa timestamps, clamped `extendedSRGB` hex).
4. Read `StorableArchiveItems.json` and temp-copied Chromium `History`/`Bookmarks`; map 1 partition/profile, unloaded pinned tabs, key re-imports on `arcId`.

## 7. Test fixture
`docs/fixtures/StorableSidebar.sample.json`: synthetic (2 profiles, 2 spaces with reversed `containerIDs`, `emoji`+`emoji_v2`, gradient+single themes, nested folders, `arc://extensions` filter, `splitView`). Negative cases: `null`, `{}`, `{sidebar:{containers:"nope"}}`, orphan string pairs, `A<->B` cycles.

## 7b. Boosts: not in Arc's folder at all
Arc Boosts live on Arc's Firestore server; macOS caches them in a LevelDB database at `~/Library/Application Support/firestore/Arc/bcny-arc-server/main/` (`000NNN.ldb`, `000NNN.log`). Not under `Application Support/Arc/` and absent on Windows.

- **Safe read:** Open `.ldb`/`.log` read-only (ignore `LOCK`/`MANIFEST`); skip blocks/records with bad CRC32C (Arc may be writing); resolve duplicate keys by highest LevelDB sequence number.
- **Ordered-code key layout:**
  - `85` + `remote_document` + `00 01` (excludes `remote_document_read_time`)
  - `BE` + `boosts` + `00 01` (collection)
  - `BE` + `<36-char boost id>` + `00 01` (document)
  - `80` (end of key) + 8-byte trailer `(seq << 8) | type` (`1`=value, `0`=delete). Inside segments: `00` -> `00 FF`, `FF` -> `FF 00`.
- **Protobuf (`firestore.client.MaybeDocument`):** Field `1` = deleted/no-doc; field `2` = `google.firestore.v1.Document` (`1` name, `2` fields, `3/4` timestamps). `Value` wire tags: `1` bool, `2` int, `3` double, `6` map, `9` array, `10` timestamp, `11` null, `17` string.
- **Fields:** All string values (`isActive` `"true"`/`"false"`, `data` JSON, ISO dates) except `featuresUsed` (string array). `creatorID` must never be imported; never commit real caches (`test/unit/arc-cache-fixture.ts` builds synthetic ones). Table blocks observed uncompressed on Mac; reader also supports snappy.

## 8. Open questions and uncertainty
Schema derived from third-party parsers/fixtures (Vane/Zen/Axo); `StorableArchiveItems.json` rests on one parser (`rafcabezas`); `StorableWindows.json` schema unknown/unused; unknown `windowTheme` variants beyond `blendedSingleColor`/`blendedGradient` rely on depth-first color fallback; verify against real macOS + Windows `StorableSidebar.json` files.
