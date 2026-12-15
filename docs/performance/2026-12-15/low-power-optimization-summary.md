# Flight App Low-Power Performance Optimization Notes (2026-12-15)

Companion notes to [`foss-earth/renderer/docs/performance/2026-12-15/temporal-framegen-performance.md`](../../../foss-earth/renderer/docs/performance/2026-12-15/temporal-framegen-performance.md) covering the flight-app (`@0sfs/fly`, `@0sfs/rc`, `@foss-earth/toolbar`, `@g-ai/ui`) CPU and DOM profiling findings from Apple M5 Low Power Mode sessions.

## Fixed Per-Frame CPU & DOM Hotspots

- **`@g-ai/ui` (`src/controls/controls.ts`)**: Replaced O(N²) `settings.list({ tab, section }).filter(...)` inside every control subscriber (~30,000 scans per `set()`/`setNote()`) with O(1) cached pair checks.
- **Exhaust reference notes (`src/flight/createFlightSimApp.ts`)**: Gated `noteExhaustReferences()` on open panel tabs (`panelTabsOpen`) with equality + 2 Hz throttle and immediate flush on panel open (`10.7 ms / 60f` → `0 ms`).
- **Hidden panel snapshots (`src/flight/createFlightSimApp.ts`)**: Gated 10 Hz `createPanelSnapshot` / `controlPanel.update` and `mapPanel.update` on `visiblePanelTabs` (flushing immediately when a tab opens), precompiled reactive mesh regex, and dirty-checked `fpsButton.textContent` in `src/flight/hud/createFlightHudBar.ts`.
- **Terrain overlap notice (`src/flight/placement/createTerrainOverlapNotice.ts`)**: Added fast `if (next === null && state === null) return;` and JS-cached DOM mirrors (`8.12 ms / 60f` → `0 ms`).
- **Flight control position markers (`@0sfs/rc/src/controlPosition.ts`)**: Memoized `(commandPercent, actualPercent, detail)` and DOM values in JS (`5.58 ms / 60f` → `0 ms`).
- **HUD toolbar fitting (`@foss-earth/toolbar/src/browser/hudBarFit.ts`)**: Guarded `style.order`, `style.maxWidth`, `toggleAttribute`, and `classList` against redundant writes before `getBoundingClientRect()`, avoided the third forced layout when overflow state didn't change, and filtered pure text-node replacements out of `MutationObserver` (`12.48 ms → ~4.6–5.3 ms / 60f`).

## Remaining Flight-Side Targets

1. **`hudBarFit` `ResizeObserver` (`~4.6–5.3 ms / 60f`)**: Live readout chips whose character count changes (e.g. position / heading / altitude digits) still trigger `ResizeObserver` → `fitHudBar.update()` → 17× `getBoundingClientRect()`. Adding fixed `min-width` / `ch` sizing to live chips or short-circuiting `fitHudBar` when spare toolbar width is large and unchanged would eliminate the rest.
2. **Attitude indicator (`src/flight/hud/attitudeIndicator.ts`, `attitudeRenderer.ts`)**: `computeAttitudeScene` (`candidateLabels`, `placeLabels`, `boxesOverlap`) runs every tick when aircraft or camera rotates, allocating temporary `{ x, y, angle }` objects and executing a separate WebGPU pass `[0..0.05 ms]` early in the frame before the main scene pass.
3. **Aircraft foreground draw count (`24` PBR draws per frame)**: Drawn on *both* real and generated frames (`ObjectRenderer` in `presentationPoses.ts`). Merging static airframe materials/submeshes (while keeping moving control surfaces / propeller separate) or baking static parts would directly accelerate both real frames and generated frames on older/mobile GPUs.
4. **Live Low Power Mode vs headless gap**: Live browser flight on M5 Low Power Mode currently runs near ~30 fps (vs 60 fps in normal power mode). Investigate macOS Low Power Mode 30 Hz `requestAnimationFrame` throttling vs real Retina + WindowServer + streaming tile overhead pushing real frames past `16.67 ms`.
