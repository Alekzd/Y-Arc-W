# Arc Browser UX Reference (for YARC)

Arc sunset date: **2026-12-22** (accounts/services shut down). Confidence tags: `[O]` official, `[C]` community, `[U]` unverified.

## 1. Keyboard shortcuts

### 1.1 Rules that apply to every shortcut
- **Space switching:** macOS uses `Ctrl+1..9` (`Cmd` is tab/browser modifier). Windows uses `Ctrl` for browser shortcuts, so Spaces use `Alt+1..9` `[C]`.
- **Remapping:** macOS customizable in Settings > Shortcuts (`Cmd+T` "Open Shortcuts"). Windows has no custom shortcuts `[O]`.
- **Page conflicts:** Website gets first crack; repeating shortcut runs Arc `[O]`. Per-shortcut "Prefer Arc vs Prefer Website" exists (e.g. `Cmd+E`; `Esc` defaults to Website so full-screen is not exited).
- **Toggle:** Pressing `Cmd+T` or `Cmd+L` again closes the Command Bar `[O]`.

### 1.2 Shortcut table

| Action | macOS | Windows | Notes |
| --- | --- | --- | --- |
| Command bar (new tab / actions) | `Cmd+T` | `Ctrl+T` | Opens centered; result -> top of Today `[O]` |
| Edit URL | `Cmd+L` | `Ctrl+L`, `Alt+D` | Prefilled, anchored to URL pill; Enter reloads `[O]` |
| New window | `Cmd+N` | `Ctrl+N` | Current space, no tab selected, command bar open `[O]` |
| Blank / Incognito window | `Ctrl+Cmd+N` / `Shift+Cmd+N` | `—` / `Ctrl+Shift+N` | Incognito = black, no Spaces `[O]` |
| New Little Arc / Move to main / Pick Space | `Opt+Cmd+N` / `Cmd+O` / `Shift+Cmd+O` | `n/a` | macOS only `[O]` |
| Toggle sidebar / Toolbar | `Cmd+S` (`Opt+Cmd+B`) / `Shift+Cmd+D` | `Ctrl+S` / `[U]` | `Ctrl+S` blocks Save As on Windows `[O]` |
| Super Copy / Copy as Markdown | `Shift+Cmd+C` / `Opt+Shift+Cmd+C` | `Ctrl+Shift+C` / `Ctrl+Alt+Shift+C` | Strips tracking params; multi-select copies all `[O]` |
| Paste URL as new tab | `Opt+Cmd+V` | `[U]` | `[O]` mac |
| Close tab / Close window | `Cmd+W` / `Shift+Cmd+W` | `Ctrl+W` (`Ctrl+F4`) / `Alt+F4` | Pinned tab: unloads & resets, keeps pin `[O]` |
| Reopen closed / Undo sidebar | `Shift+Cmd+T` (`Cmd+Z`) / `Cmd+Z` | `Ctrl+Shift+T` / `Ctrl+Z` | Reopens Peek too `[O]` |
| Pin / Unpin / Clear Today | `Cmd+D` / `Shift+Cmd+K` | `Ctrl+D` / `Ctrl+Shift+K` | `[O]` |
| Sidebar item 1..8 / 9th or last | `Cmd+1..8` / `Cmd+9` | `Ctrl+1..8` / `Ctrl+9` | Favorites included by default `[O]` |
| Next / Prev sidebar tab | `Opt+Cmd+Down` / `Up` | `Ctrl+Alt+Down` / `Up` | Skips collapsed pinned tabs `[O]` |
| Recent-tab switcher (MRU) | `Ctrl+Tab` (`Ctrl+Shift+Tab` / `` ` ``) | `Ctrl+Tab` | `Ctrl+W` while held closes highlighted `[O]` |
| Switch Space N / Next / Prev | `Ctrl+1..9` / `Opt+Cmd+Right/Left` | `Alt+1..9` / `Ctrl+Alt+Right/Left` | Also 2-finger sidebar swipe, mouse 4/5 `[O/C]` |
| Split: Add / Close pane / Focus N / Next-Prev | `Ctrl+Shift+=` / `-` / `1..` / `] [` | `Ctrl+Shift+=` / `-` / `[U]` | Max 4 panes; `Opt+click` link/tab splits `[O/C]` |
| Find / Next / Prev | `Cmd+F` / `Cmd+G` / `Shift+Cmd+G` | `Ctrl+F` / `Ctrl+G` / `Ctrl+Shift+G` | `[O/C]` |
| History / Downloads / Archive | `Cmd+Y` / `Shift+Cmd+J` / `Cmd+T` | `Ctrl+H` / `Ctrl+J` / `Ctrl+T` | `[O/C]` |
| DevTools / Console / View Source | `Opt+Cmd+I` (`F12`) / `Opt+Cmd+J` / `Opt+Cmd+U` | `Ctrl+Shift+I` (`F12`) / `Ctrl+U` | `[O/C]` |
| Reload / Hard reload / Stop | `Cmd+R` / `Shift+Cmd+R` / `Cmd+.` | `Ctrl+R` (`F5`) / `Ctrl+Shift+R` / `Esc` | `Cmd+click` Reload duplicates `[O]` |
| Zoom in / out / reset | `Cmd++` / `Cmd+-` / `Cmd+0` | `Ctrl++` / `Ctrl+-` / `Ctrl+0` | `[O]` |
| Back / Forward | `Cmd+[` / `Cmd+]` (`Cmd+Left/Right`) | `Alt+Left` / `Alt+Right` | `Cmd`/middle-click opens in new tab `[O]` |
| Extensions cycle / Capture / Peek expand | `Cmd+E` / `Shift+Cmd+2` / `Cmd+O` | `[U]` / `n/a` / `Ctrl+O` | `Shift+click` opens Peek `[O]` |
| Command bar: Actions / Del suggestion / Instant / Site Search | `Tab` or `/ ` / `Opt+Cmd+Backspace` / `Shift+Enter` / `Tab` | same (no Site Search) | Site Search macOS-only `[O]` |

**Verified missing on Windows:** Little Arc, Easels/Notes/Capture, Boosts `[U]`, Air Traffic Control `[U]`, custom shortcuts, Site Search.

## 2. Sidebar anatomy and behavior

### 2.1 Vertical layout (top to bottom), macOS
1. **Top bar:** Traffic lights inside sidebar + toggle, Back, Forward, Reload (Win: top-right min/max/close + thin top toolbar for Split + pinned extensions).
2. **URL pill:** Domain-only by default; Site Control Center, copy URL, Boost indicator; pinned extensions on hover.
3. **Favorites:** Square tiles, **max 12 per Profile** (~4/row); unread badges, audio indicator, Live Calendar join; double-click resets to pinned URL.
4. **Space header:** Emoji + name; click collapses/expands Pinned (bold if collapsed with active pinned tab).
5. **Pinned:** Pinned tabs, nested folders, pinned splits, shared/Live Folders.
6. **Divider + `Clear` + `+ New Tab`:** Hover reveals `Clear` (`Shift+Cmd+K`).
7. **Today tabs:** Ephemeral; new tabs insert at **top** under `+ New Tab`.
8. **Media tray & Update banner:** Above bottom bar (YARC: *Restart to Update* pill; relaunch card after 7d or 1d on Electron bump).
9. **Bottom bar:** Left = Library; Center = Space icons (drag to reorder); Right = `+` menu.

### 2.2 Interactions
- **Hidden sidebar (`Cmd+S` / drag to 0):** Left-edge hover reveals floating sidebar. YARC grace: 32px past edge, 300ms hide delay (`src/main/browser.ts`); shows "New Tab Created" toast on background open.
- **Left-only:** Arc rejected right-side sidebar; YARC right-side option is intentional divergence.
- **Multi-select:** `Cmd+click`/`Shift+click`; "Archive Below" archives tabs underneath.

### 2.3 Auto-archive (Today tabs)
**Default 12h** (12h/24h/7d/30d), **per Profile**, synced. Media tabs, Pinned tabs, Favorites **never** auto-archive. Little Arc: **6h**.

### 2.4 Window framing and visual treatment
Rounded content card inside Space theme chrome (1-3 color gradient, intensity/grain, light/dark/auto). Incognito = black. Link-hover pill dodges cursor.

## 3. Spaces and Profiles

### 3.1 Definitions & 3.2 What lives where
A Space belongs to **exactly one Profile**; a Profile can back many Spaces.

| Item | Scope |
| --- | --- |
| Pinned tabs, Folders, Today tabs, Theme, Icon, Name | **Space** (Today tabs shared across windows) |
| Favorites, Cookies, Logins, History, Extensions, Passwords, Search engine, Auto-archive timing, Command Bar history | **Profile** |
| Archive | **Global** (restore returns tab to source Space) |

### 3.3 Switching behavior
Moving a tab to a Space with another Profile warns (loses cookies/session). Little Arc remembers Profile per domain; Air Traffic Control routes URLs to Spaces by domain rules.

## 4. Pinned tab semantics

- **Pinned URL vs live URL:** Stored separately. Navigating away shows `[favicon] / [title]`; clicking favicon (or "Reset Tab") reloads pinned URL; `Cmd+click` favicon resets AND opens previous URL in new tab.
- **Off-domain links:** Links to another domain inside a pinned tab or Favorite open in **Peek** (meeting links open in new tab).
- **Closing (`Cmd+W` / `x`):** Unloads page and resets to pinned URL while **keeping the pin** (File menu shows "Close Tab", not "Archive Tab"). Clicking row later loads pinned URL.
- **Drag & drop:** Above/below divider pins/unpins; top area favorites; left/right half of tab splits; `Opt+drag` duplicates.

## 5. Command Bar

Invocation: `Cmd+T` (centered), `Cmd+L` (URL pill).
Ordering `[U]`: (1) Top hit, (2) Clipboard "Paste and Go", (3) Switch-to-Tab (cross-Space, focuses existing tab), (4) History/Nav, (5) Search suggestions, (6) Actions (`Tab` or `/ ` enters Actions-only mode).

### 5.1 Site Search ("Tab to Search")
macOS-only in Arc. Type keyword (`you`) + `Tab` -> query mode (`%s` URL templates in `src/shared/site-search.ts`). YARC requires >=2 chars unless 1 char is exact name (`x`). Backspace on empty query restores typed text; Enter on empty query opens site root.

## 6. Feature summaries

- **Split View:** 2-4 panes horizontal/vertical; single sidebar row with split favicons. Pane bars: back/forward, host (click = `Cmd+L`, link icon = copy), close; focused pane adds reload + Split menu. "Remove Split View" un-splits without closing tab; "Expand Current Split" keeps focused pane alone.
- **Multiple windows:** Shared sidebar (`StorableSidebar.json` has 1 pinned + 1 unpinned container per Space). Per-window (`StorableWindows.json`): `focusedSpaceID`, `splitViewState` (`windowContentIDs`, `focusedContentID`), `sidebarMode`, `expandedItems`, bounds. `Cmd+N` cascades (+14pt y), current Space, no selection, Command Bar open. **Tab Handoff:** tab has 1 live instance; focused window holds live page, other window shows non-focused view. Quit restores all open windows. (See `docs/multi-window.md`.)
- **Little Arc (macOS only):** Floating 1/3-width window for external links; 6h auto-archive; `Cmd+O` moves to main window.
- **Peek:** Modal preview for off-domain pinned links, `Shift+click`, Easels/Notes, folder peek. `Cmd+Z` / `Shift+Cmd+T` reopens.
- **Boosts / Easels / Notes / Archive / Library:** Boosts (per-site CSS/JS/Zap/color, macOS); Easels (freeform + live captures, macOS; `Export all Easels` -> `easel.json`, see `docs/canvas.md` section 5.3); Notes deprecated 2024; Archive (searchable closed/Little Arc tabs).
- **Mini Player & YARC Floating Player:** Leaving a playing video (even page-muted; never paused) opens always-on-top 16:9 window (double-click returns to tab, `-` minimizes to sidebar media card, `x` closes). **YARC implementation (`floating-player.ts`):** Electron cannot host Chromium's PiP surface in an independent window, so it reparents the tab's `WebContents` into a frameless `NSPanel`/always-on-top window and lifts `<video>` into the top layer as a fullscreen popover under a transparent control view; cross-origin iframe videos fall back to sidebar cards.
- **Site permission prompts (`prompt-view.ts`, `permission-queue.ts`, `site-permissions.ts`):** Hangs under URL pill; YARC shows host (not Arc's full origin). Allow persists in `Profiles/<id>/permissions.json` (mic/camera separate); Not Now / `Esc` blocks for session, 3 Not Nows across launches triggers 1-week Chrome-style embargo. Cross-origin frames cannot request notifications; background tabs queue until shown.

## 7. Default behaviors

External links open in Little Arc (macOS) or Today tab in active Space (Windows). New tabs insert at top of Today. `Cmd+W` with no tab selected closes window. Media tabs never auto-archive.

## 8. Clone projects (prior art)

Re-Arc, Nook, Lilo, Vane, Kite, Zen agree on 3-tier sidebar, unload-on-close pinned tabs, per-profile Favorites, and mini window for external links.
