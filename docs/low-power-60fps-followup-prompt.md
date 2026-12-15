# Follow-Up Optimization Prompt: Locked 60 fps in Low Power Mode & Older Devices

Use this prompt to resume deep performance optimization across `0sfs/*`, `foss-earth/*`, and `g-ai/ui` after the 2026-12-15 temporal reconstruction, frame generation, and initial GPU/CPU optimization milestones.

---

## Prompt

You are resuming performance optimization of the 0SFS flight simulator (`~/gh/0sfs/fly`) and its underlying FOSS Earth renderer/engine/sky stack (`~/gh/foss-earth/{renderer,sky,engine,app,toolbar}`, `~/gh/0sfs/{rc,exhaust}`, `~/gh/g-ai/ui`).

### Mission & Success Criteria
Temporal reconstruction (TAAU / Native AA), multi-frame generation (`2×`/`3×`/`4×`, Extrapolate & Interpolate), and the shared `Record` tab are working and look native-quality, passing **168/168** cases in the WebGPU + WebGL2 ground-truth temporal oracle (`scripts/check-temporal-artifacts.mjs --backend both`).

The current performance state on an **Apple M5 Mac**:
- **Normal power mode:** Smooth `60 fps`.
- **macOS Low Power Mode (live interactive browser):** Still drops to **`~30 fps`**.
- **Older devices (M1 / older Intel iGPU / older phones / WebGL2-only devices):** Not yet profiled/tuned, and must also run smoothly and degrade gracefully.

Your goal is to push GPU, CPU, memory bandwidth, and adaptive scaling as far as technically possible so that:
1. Interactive flight holds **60 fps even in macOS Low Power Mode on Apple M5** (or if macOS Low Power Mode forces a 30 Hz browser `rAF` cap, prove that definitively with instrumentation and still drive frame times well below `16.67 ms` p95 with massive headroom!).
2. **Older devices (slower GPUs, WebGL2, integrated GPUs, lower-end CPUs, untimed GPU adapters)** get major real-world FPS gains and automatic quality/resolution/cadence scaling without disarming frame generation or tanking visuals.
3. **Zero visual or temporal regressions:** All **168/168** WebGPU + WebGL2 combinations in `npm run check:temporal-artifacts -- --backend both` must continue to pass with `0` errors and comparable PSNR/SSIM/L1/sharpness.

### What Has Already Been Completed & Committed
Read these two engineering summaries first for exact measurements, file locations, and invariants:
- `~/gh/foss-earth/renderer/docs/performance/2026-12-15/temporal-framegen-performance.md`
- `~/gh/0sfs/fly/docs/performance/2026-12-15/low-power-optimization-summary.md`

Key optimizations already shipped:
- **GPU shaders & WebGPU TBDR passes:**
  - `frameGenerationPass.ts`: Single WebGPU generated `MainRenderPass` via `restoreDefaultFramebuffer(true)` + `engine.clear(CLEAR_BLACK, true, true, false)` (eliminated wasted empty `MainRenderPass`, cut generated-frame `MainRenderPass` to **`0.52–0.58 ms`** at 1080p in LPM); precomputed `invSizes`; SIMD RCAS; 1-iteration sky parallax; pre-blend disocclusion skip + single dominant RCAS in `Interpolate`; sky RCAS skip on both `alpha == 0` and `alpha != 0`.
  - `temporalUpscalePass.ts`: Integer `textureLoad`/`texelFetch`, 5-tap X depth dilation, 5-tap cross color reconstruction & YCoCg variance clipping (cut 4 corner loads + 44% register pressure), sky/smooth-patch (`< 0.022`) 1-tap fast path, bilinear history on high motion (`blend >= 0.35`) or subpixel-centered UV (`histFrac > 0.42`), TBDR `autoClear = engine.isWebGPU || first === pass`.
  - `createExposurePass.ts`: `WeakMap<GPUTexture, ...>` bind-group cache for ping-ponging `TemporalInputA/B`; precomputed `Math.pow` constants in `sync()`.
  - `frameGeneration.ts`: Relative low-power/older-GPU circuit breaker `max(2.5 ms, min(7.5 ms, worldGpuMs * 0.45))`.
- **CPU, scheduling & DOM:**
  - Time-sliced `pumpMaps` + coastline/overlay/vector + `preparationTick` onto the generated tick immediately preceding the next real render (`predictNextTick()` → `"generate-prep-maps"` in `frameGeneration.ts`, `rendererLifecycle.ts`, `borrowedFrameClosure.ts`, `runtimeComposition.ts`, `createGlobeRuntime.ts`), cutting `Interpolate 4×` real-frame CPU in Low Power Mode from **`20.24 ms → 4.0–7.2 ms`** and `p95 dt` from **`37.4 ms → 21–22.6 ms`**.
  - Pooled `DrawPose`/`Matrix` scratch buffers (with `released` double-free guard) and stopped mutating `ObjectRenderer.renderList` Proxy (`presentationPoses.ts`).
  - Zero-thrash `createSunLensFlare.ts` occluder list diffing + dirty-checked vertex buffer uploads.
  - Fast `collectForeground()` (`WeakMap` reactive cache + `staticWorldRoot` fast-skip + `dynamicRoots`-only subtree walk in `motionVectors.ts`).
  - Eliminated O(N²) settings control scans (`g-ai/ui/src/controls/controls.ts`), per-frame `noteExhaustReferences()` (`createFlightSimApp.ts`), hidden-tab panel snapshots, `createTerrainOverlapNotice` DOM churn, `@0sfs/rc/controlPosition` DOM churn, `hudBarFit` `MutationObserver` text-node reflows and redundant style writes, and `createRasterTilesRuntime` `JSON.stringify` allocations.

### Critical Invariants & Dead Ends (Do NOT Regress or Re-Attempt)
1. **Do NOT set `autoClear = false` on WebGPU `PostProcess`es:** Babylon translates `autoClear = false` to `loadOp: "load"`, causing full-target DRAM reads on Apple Silicon TBDR (`+0.45 ms`). Keep `autoClear = engine.isWebGPU || first === pass`.
2. **Do NOT call `restoreDefaultFramebuffer(true)` alone without `engine.clear(...)` in `frameGenerationPass.ts`:** On reverse-depth WebGPU, deferred pass creation inside `draw()` runs `_startMainRenderPass()` *after* `bindPresentation()`, clobbering `depthFunc = Constants.ALWAYS` back to `GEQUAL` and breaking overlay/compass rendering.
3. **Never mutate an array assigned to Babylon's `ObjectRenderer.renderList` or `RenderTargetTexture.renderList`:** Its Proxy traps trigger `_markSubMeshesAsDirty` → `PBRMaterial._prepareEffect` on every submesh.
4. **Keep `DrawPose.released` double-free guard in `presentationPoses.ts`:** `reset()` releases `poses`, `display`, `current`, `previous`, and `overlays`; without it, switching `3× → 4×` aliases main & overlay camera poses.
5. **Always advance `rasterTilesRuntime.reportFrame` + `lastRasterFrameAt` on `skipWorld` frames:** Otherwise auto-detail sees 15–30 fps intervals and falsely coarsens map detail.
6. **Keep pre-existing unrelated error untouched:** `0sfs/fly/src/flight/mods/wasmModRuntime.ts(325,50): TS2739` is pre-existing and out of scope.
7. **Never push/deploy without asking, never add AI attribution to commits, and never mention private repositories in public files.**

### Prioritized Investigation & Optimization Plan

#### Phase 0 — Diagnose the Live `~30 fps` Low Power Mode Gap First
Before guessing, measure live Low Power Mode behavior (and compare Chrome vs Safari / WebGPU vs WebGL2, plus headless vs real interactive window):
1. Measure actual `requestAnimationFrame` callback intervals (`dt` histogram) in Low Power Mode on macOS: is the OS/browser capping `rAF` to 30 Hz, or is live frame time (`cpu + gpu + compositor`) crossing `16.67 ms` and snapping VSync 60→30 Hz?
2. Measure what differs between headless `live.mjs` (`~60 fps`, `p95 = 22.6 ms`, no Google 3D Tiles key, fixed 1920×1080) and interactive `npm run dev` (Retina DPR, actual viewport dimensions, Google 3D Tiles / live raster imagery, full HUD/CSS animations/backdrop-filter blur, mouse/keyboard/gamepad input, audio/JSBSim).
3. Check whether **CSS `backdrop-filter: blur(...)`**, HUD animations (`@keyframes hud-chip-spin`), or multiple WebGPU/WebGL canvases (main canvas + attitude canvas + engine orbs) are forcing expensive macOS WindowServer / compositor passes in Low Power Mode!

#### Phase 1 — High-Impact GPU & Pass-Graph Optimizations (Huge Wins for Both LPM & Older GPUs)
Look at the remaining real-frame WebGPU pass timeline at 1080p in LPM (`deep-xray3` / `deep-xray4`, `~4.0–4.9 ms` GPU execution, `~11 ms` span):
1. **Eliminate the wasted empty `MainRenderPass[1]` (`clear/clear`, `0.21 ms` + 16 MB DRAM write) AND the `load/load` on `MainRenderPass[last]` (`TemporalResolve`, 16 MB DRAM read) on EVERY real frame:**
   - Currently `scene._clear()` clears the swapchain before `TemporalInput`, and `PostProcessManager._finalizeFrame()` calls `engine.restoreDefaultFramebuffer()` (`load/load`) before `TemporalResolve` even though `TemporalResolve` overwrites 100% of color and depth.
   - Investigate cleanly bypassing the unused initial swapchain clear when a fullscreen post-process chain targets the default framebuffer and opening the final `MainRenderPass` with `clear/clear` (respecting Panini, VR/XR, secondary cameras, and WebGL2).
2. **Reduce real-frame fullscreen pass count (4 passes → 2–3 passes):**
   - Currently: `TemporalInput` (720p HDR) → `ExposureToneMap` (720p `rgba8`) → `TemporalUpscale` (1080p `rgba8`) → `TemporalResolve` (1080p swapchain + depth + 24 aircraft draws).
   - **Idea A — Fuse `ExposureToneMap` into `TemporalUpscale`** (or evaluate fusing tone-mapping directly when sampling `TemporalInputA/B` in `TemporalUpscale` — eliminates an entire 720p render pass + RTT write + RTT read! Check metering histogram compatibility since compute histogram reads `TemporalInputA/B` directly!).
   - **Idea B — Eliminate `TemporalResolve` pass when `frameGeneration === "off"` and `upscalingSharpness === 0` (or fuse optional RCAS into `TemporalUpscale` / single-pass resolve when frame generation is off)** — saves a full 1080p read+write pass on every `Off (1×)` frame (massive win on older GPUs and mobile!).
   - **Idea C — Optional `shader-f16` (FP16) path on WebGPU adapters that support it (`device.features.has("shader-f16")`)** for `TemporalUpscale`, `FrameGenPresent`, and `ExposureToneMap` — Apple Silicon (M1–M5) executes FP16 at 2× throughput and half the register footprint!
3. **Aircraft foreground draw count (`24` PBR draws on BOTH real AND generated frames):**
   - Look at `deep-xray3`: `GEN` `MainRenderPass` executes `25` draws (`1` `FrameGenPresent` + `24` aircraft PBR submeshes!). On older GPUs / WebGL2, 24 separate PBR draw calls per generated frame is a major bottleneck!
   - Investigate merging static airframe submeshes / sharing materials (keeping animated control surfaces, gear, and propeller separate), or instancing/batching, AND checking if aircraft PBR shaders can use simpler lighting/frozen defines when sky environment is steady.
4. **Sun lens flare GPU cost (`sky-flare-depth` + `sky-flare-visibility` + glare pass on `TemporalInput`, `~1–2 ms` pass time):**
   - Investigate running the occlusion probe at lower cadence (e.g. 15–30 Hz or when sun/camera angle moved > threshold) or using the existing scene depth buffer instead of rendering a separate `sky-flare-depth` RTT!

#### Phase 2 — Remaining Real-Frame & Steady-State CPU Hotspots
From `deep-xray2` / `deep-xray4` V8 flamegraphs (in Low Power Mode):
1. **Babylon `scene.render()` per-submesh overhead (`4.5–5.8 ms` on LPM E-cores):**
   - `PBRMaterial._prepareEffect` (`9.8 ms / 60f`), `StandardMaterial.isReadyForSubMesh` (`5.1 ms / 60f`), `SubMesh._update` (`10.5 ms / 60f`), `TransformNode.computeWorldMatrix` (`8.7 ms / 60f`), `GPUQueue.writeBuffer` (`8.6 ms / 60f`), `Scene._evaluateActiveMeshes` (`7.6 ms / 60f`), `terrainLightPlugin.bindForSubMesh` (`6.6 ms / 60f`).
   - Investigate:
     - Freezing static terrain tile materials (`material.freeze()` with targeted unfreeze only when lighting/fog/snow/hillshade defines actually change — NOT every uniform update!), or `scene.performancePriority` / `doNotSyncBoundingInfo` / `freezeWorldMatrix()` on static terrain tiles (updating only when floating origin shifts, or sharing one `worldRoot` transform without per-tile matrix recomputation!).
     - Eliminating redundant `GPUQueue.writeBuffer` calls in `terrainLightPlugin` / `imageryMaterialPlugin` / `oceanSurfacePlugin` / `AbstractMesh.transferToEffect`.
     - Checking why `SubMesh._update` burned `10.5 ms / 60f` (bounding-info updates on static terrain tiles!).
2. **Terrain & imagery selection (`69 ms / 60f` in `interp-4x`):**
   - `terrainSelector.measure`, `imagerySelector.surfaceSamples`, `terrainHeightBatches.sample`, `createRasterTilesRuntime.heightsAt`, `uploadStagedTerrainPositions` (`updateDynamicVertexBuffer`).
   - Investigate smarter camera-movement hysteresis before re-running full quadtree selection, throttling `reselectWhileMoving` adaptively under load/low-power, and batching/spreading dynamic vertex buffer uploads across frames.
3. **Remaining HUD / UI micro-hotspots:**
   - `hudBarFit.ts` `ResizeObserver` (`~4.6–5.3 ms / 60f`): stabilize live readout chip widths (CSS `min-width` in `ch` / fixed width containers) or short-circuit `fitHudBar` when ample spare bar width exists.
   - `attitudeIndicator.ts` / `attitudeRenderer.ts`: pool scratch objects instead of allocating `{ x, y, angle }` hundreds of times per frame, and check whether the separate attitude WebGPU canvas pass can skip redundant sub-pixel redraws (`< 0.1 px` angular delta) or run at half rate under heavy load.

#### Phase 3 — Older Devices, WebGL2 & Adaptive Scaling
1. **Profile WebGL2 explicitly** (`live.mjs webgl2 ...`) and simulated slower GPUs (e.g. higher render resolution / software / throttled CPU via CDP `Emulation.setCPUThrottlingRate`!) so optimizations actually help older laptops, Intel iGPUs, and mobile devices — not just Apple Silicon WebGPU.
2. **Dynamic resolution on untimed adapters (Safari / WebGL2 without `EXT_disjoint_timer_query_webgl2`):**
   - Currently `canTimeGpuFrames(engine) === false` disables `DynamicPresentationResolution` completely. Design a safe, jitter-free fallback (or smart conservative initial `automaticOutputScale` / `renderScale` + wall-clock frame-time governor when CPU time is clearly small compared to `rAF` interval) so older devices without GPU timer queries still automatically scale down to hit 60 fps instead of running full-res at 18 fps.
3. **Dynamic resolution + Frame Generation synergy:**
   - Verify how `DynamicPresentationResolution` steers `renderScale` and `outputScale` when `frameGeneration` is `2×`/`3×`/`4×` (`lastWorldGpuMs` budget vs `1000 / targetFps` — remember a single real frame STILL needs to finish within `< 16.67 ms` to avoid dropping a vsync on the real frame!).
   - Explore adaptive frame-generation multiplier or automatic `resolutionScale` floor tuning (`0.5` vs `0.4` with TAAU on very weak GPUs, verified with the oracle!).

### Required Verification Before Finishing
1. **Full 168-combo ground-truth temporal oracle (BOTH WebGPU & WebGL2):**
   - Start a temporary dev server on port `7478`: `npm --prefix ~/gh/0sfs/fly run llm-dev -- --port 7478`
   - Run: `node ~/gh/0sfs/fly/scripts/check-temporal-artifacts.mjs --backend both --out ~/gh/0sfs/fly/build/temporal-artifacts/next-opt-oracle/report.json`
   - Require **84/84 WebGPU + 84/84 WebGL2 PASS, 0 errors**, and compare aggregate PSNR/SSIM/L1/sharpness against baseline.
2. **Before/after benchmarks (WebGPU & WebGL2, normal + Low Power Mode / throttled CPU):**
   - Run `cd ~/gh/0sfs/fly && node build/temporal-artifacts/live.mjs webgpu deep-xray <run-name> 1920 1080` (and extend for WebGL2 / Retina / live-mode comparison).
3. **Unit tests, typechecks & consumer builds:**
   - `npm --prefix ~/gh/foss-earth/renderer run check:implementation`
   - `npm --prefix ~/gh/foss-earth/toolbar run test && npm --prefix ~/gh/foss-earth/toolbar run build`
   - `npm --prefix ~/gh/foss-earth/engine run typecheck` + `globeRuntime.test.ts`
   - `npm --prefix ~/gh/foss-earth/sky run typecheck` + `createExposurePass.test.ts` / lens flare tests
   - `npm --prefix ~/gh/foss-earth/app run typecheck` + `runtimeComposition.test.ts` / `createGlobeApp.test.ts`
   - `npm --prefix ~/gh/0sfs/fly run typecheck` (confirm 0 new errors beyond pre-existing `wasmModRuntime.ts:325`) + HUD/overlap/temporal tests.
4. **Cleanup:** Kill any temporary dev servers on port `7478` and confirm `lsof -iTCP:7478 -sTCP:LISTEN -n -P` is empty before returning.
