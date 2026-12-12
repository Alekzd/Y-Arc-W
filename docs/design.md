# Design System

CSS is the source of truth for values. Design is original — never trace or measure another browser.

## Principles

1. **Space-driven color**: Spaces set `--space` / `--space-2` via `useSpaceTheme`; `src/renderer/src/tokens.css` mixes surfaces, accents, and gradients for light (`:root`) and dark (`[data-appearance='dark']`).
2. **Page as card**: Web content sits inset with rounded corners (`PAD` in `core/window.ts`, `setBorderRadius(8)` in `core/tab.ts`).
3. **Sidebar as chrome**: Panels mount in a transient transparent overlay view only while open. Layering uses native view order (window UI -> tabs -> overlay -> Peek -> permission prompt), not CSS `z-index`.
4. **Platform framing**: macOS uses vibrancy and inset traffic lights; Win/Linux use a 32px caption strip over solid gradients.

## Tokens & Contrast

- **Enforcement**: Hex literals outside `tokens.css`, `canvas.css`, and `panels/spotlights.css` fail `test/unit/design-tokens.test.ts` (no new exceptions). Shared main/CSS lengths live in `SIDEBAR_CSS_LENGTHS` (`src/shared/sidebar-geometry.ts`).
- **Scoped surfaces**: Settings/Library share `--set-*` (`panels/settings.css`); permission prompts use neutral `--perm-*` (`prompt.css`); Canvas uses `--canvas-*` with its own theme toggle (`canvas.css`).
- **Contrast & geometry**: Use `--text-on()` on arbitrary fills (flips near-black at oklch L >= 0.58). `--text-3` (~3.4:1) is hints/counts only. Inner radius = outer minus border.
- **Typography**: System UI sans stack (whole-px sizes, weights 400-700) + bundled Space Grotesk 700 (`--font-display`, Latin, SIL OFL, from `yarc://ui/`).

## Sea, Motion & Library UX

- **The Sea (`src/renderer/src/sea/`)**: Four `transform`-only sine waves synced across windows/overlay/practice via negative `animation-delay` (`wavePhase`), active only when `data-moving` (visible + focused) and halted under Reduce Motion (stops everything except spinner, progress bar, welcome fade).
- **Sea spaces**: Force light appearance, apply `--favicon-edge` halo for dark-mode white favicons, and back sidebar with `--sea-frost` (no `backdrop-filter`).
- **Library (`panels/library.css`)**: Reuses fixed Settings shell (no resize across sections). Header/controls stay fixed while rows scroll; search autofocuses; single-choice pills hide; repeat visits fold; hover actions keep fixed width; infinite scroll loads on intersection.
