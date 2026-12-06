# Review: 60 fps on Snapdragon 835 phones — 11 November 2026

This answers the [review prompt of 10 November](prompts/sota-review.md).
Nothing was run on a phone or in a browser for it. I checked the prompt's
claims against the code it describes:

- Babylon.js 8.56.2 (`@babylonjs/core`, written `bjs/` below);
- the current FOSS Earth checkout (`foss-earth/`);
- this repository and its sibling packages.

I also searched the web for evidence on Adreno 5xx GPUs, Chrome on Android
and Babylon's uniform buffers. The sources are listed at the end.

**Tags.**

- **[K]** Known: I checked it in the code or in a cited source.
- **[I]** Inferred from checked facts and arithmetic.
- **[G]** A guess from experience. The ranges are wide on purpose.
- **⚑** It depends on a browser or driver fact I am unsure of.

**Units.** Gains are in milliseconds per frame on an SD835, at today's mix
of work, unless a line says otherwise.

**Section numbers.** 4.1–4.4 and 5a–5f are the prompt's sections. 0.1–0.8
and 1.1 are this review's.

## Summary

- **The target.** Commit to an even 30 fps on SD835 phones, and to 60 fps
  one GPU class up. Even 30 fps in streaming flight may need more than six
  weeks.
- **The arithmetic.** It is optimistic in four ways that it does not count:
  - p95 frames, which the 100 ms map jobs set;
  - the GPU, which the plan does not measure;
  - the quarter of the main thread that lies outside the instrumented
    sections;
  - per-second work, which does not halve at 30 fps.
- **The evidence.** The desktop WebGL2 runs used a different uniform path
  from the one the phones will run. So the desktop profile cannot rank the
  H2 options until that path has been measured.
- **The order.**
  1. Measure on a phone first.
  2. Then make the cheap, exact engine changes: the uniform path, the 100 ms
     cadence, and one terrain material with the engine's own culling.
  3. Pursue option A only if a ceiling arm on the phone shows it is worth it,
     and only by turning Babylon's floating origin off altogether.

## 0. Where the numbers or the reasoning are wrong

### 0.1 The desktop WebGL2 runs used a different uniform path from the phones [K]

- **The desktop.** Babylon turns uniform buffers (UBOs) off for every Mac
  Chrome user agent, headless included. `ThinEngine.ExceptionList` holds
  `{ key: "Mac OS.+Chrome", targets: ["uniformBuffer"] }`
  (`bjs/Engines/thinEngine.js:3793`). So the following runs all sent plain
  `uniform*` calls instead of UBO updates:
  - the WebGL2 rows of 4.1 and 4.3;
  - the 10 November run.
- **The phones.** The only mobile entry, `Chrome/12\d\..+?Mobile`, matches
  Chrome 120–129 only. These all run with UBOs on:
  - Chrome 138, the Galaxy S8's last version;
  - current Chrome on the Pixel 2 and the OnePlus 5.
- **What the phones' path does.** Every drawn tile uploads two UBOs on every
  moving frame:
  - **Its mesh UBO.** The floating-origin override copies the matrix's
    `updateFlag`, and then `OffsetWorldToRef` calls `markAsUpdated`
    (`bjs/Materials/floatingOriginMatrixOverrides.js:24, 105, 161`).
    - So the buffer's matrix cache never hits.
    - `update()` then sends a `bufferSubData`.
  - **Its material UBO.** Each tile has its own `StandardMaterial`
    (`foss-earth/engine/src/babylon/createRasterTilesRuntime.ts:340`).
    - The terrain-light and region-highlight plugins write values relative to
      `scene.floatingOriginOffset`, which is the eye
      (`foss-earth/engine/src/babylon/imagery/terrainLightPlugin.ts:612–650`,
      `foss-earth/engine/src/babylon/terrainRegionHighlight.ts:133–149`).
    - So these values change whenever the eye moves.
- **5a describes WebGPU.**
  - `writeBuffer` is a WebGPU call.
  - On WebGL2 a 16-float matrix skips the `Math.fround` comparison
    (`bjs/Materials/uniformBuffer.js:496`).
  - `update()` then sends the whole buffer.
- **The harnesses disagree.**
  - The 7 November startup-audit tool sets the phone viewport with
    `mobile: true`, but it keeps the Mac user agent. So its UBOs are off.
  - FOSS Earth's browser-testing `phone` device overrides the user agent to
    Android. So its UBOs are on.
- **So nobody has profiled the phones' path.** Two cheap arms fix that:
  - on the M5, set `engine.disableUniformBuffers = false` right after the
    engine is created, before any material exists;
  - on the phone, set it to `true` to get today's desktop path.

### 0.2 Terrain selection has no time budget [K]

- **Budgeted:**
  - imagery selection and residency uploads, by
    `map.imagery.selectionTimePerFrame` at 2 ms
    (`foss-earth/engine/src/babylon/imagery/createImageryRuntime.ts:585, 1394`);
  - terrain mesh rebuilds, by `map.terrain.meshRebuildTimePerFrame` at 2 ms.
- **Not budgeted: terrain selection.**
  - `selectTiles` → `selectTerrain` runs to completion.
  - While the view moves, it runs at most every 100 ms
    (`map.terrain.reselectWhileMoving`,
    `foss-earth/engine/src/babylon/createRasterTilesRuntime.ts:1957–1964`).
  - Only `map.terrain.maxTiles`, 512, bounds it.
- **What this changes in 4.4.**
  - The first "why ×10 may mislead" point holds for imagery only.
  - Terrain selection pays the full ×10.
- **The budgets did not bind on the desktop either.** At 4× and 6×, the
  7 November report found that imagery and terrain selection "took the same
  time a second in both arms".
- **Two updates double the ceiling.**
  - Each of the frame's two map updates has its own budgets.
  - On a CPU slow enough to use them all, that allows 2 × (2 + 2 + 2) = 12 ms
    of map work in one frame [I].

### 0.3 The arithmetic uses means, but the budget is p95, and p95 is set by 100 ms jobs [I]

- **The evidence in 4.1.**
  - `map` has a mean of 1.1 ms and a p95 of 3.8–4.3.
  - `flight/view` has a mean of 0.85–0.90 and a p95 of 3.4–3.7.
- **Why.** Three jobs each run every 100 ms: terrain reselection, imagery
  restarts and the loaded-detail readout.
  - At 60 fps that is one frame in six, or 17% of frames.
  - So the p95 frame is one of these frames.
- **The size on a phone.**
  - At 4×, terrain selection takes 53–56 ms/s over 8.5–10 runs a second:
    5.3–6.6 ms a run.
  - An SD835 is 2.5× slower than the M5 at 4×, on the prompt's own scale. So
    a run takes about 13–17 ms, all in one frame. That is more than the whole
    budget.
  - The readout, at 27–31 ms/s at 4×, adds about 7–9 ms when it lands in the
    same frame.
- **So no cut in the mean reaches 12 ms at p95** while these jobs run whole.
  The same holds at 30 fps, where a 100 ms job lands in one frame in three.
- **The cheapest check needs only the M5.** Take the frame profiler's
  per-frame series at 4× and 6×, and split the frames by which 100 ms jobs
  ran in them.

### 0.4 The GPU ratio is nearer 15× than 7–8×, and the terrain is dense [I]

Confidence: medium.

- **The benchmark.** GFXBench 5 Aztec Ruins offscreen, from Notebookcheck's
  aggregates [K]:
  - Adreno 540: about 9.7 fps (High) and 25.6 fps (Normal);
  - the M5's 10-core GPU: about 142 and 406.
  - The ratios are 14.6× and 15.9×.
  - Whether a game benchmark transfers to this terrain shader is an inference.
- **The globe pass.**
  - It takes 1.9–2.7 ms at 0.92 MP on the M5, which is an upper bound.
  - At 0.68–0.85 MP that becomes about 21–37 ms at 15×, or 10–19 ms at the
    prompt's own 7.5×.
  - Either way it can exceed 12 ms. At 15× it threatens 30 fps too.
- **The geometry.**
  - 220 visible tiles × 64 × 64 × 2 is 1.8 M triangles a frame, drawn into
    0.68–0.85 MP: 2.1–2.6 triangles a pixel on average.
  - The far tiles are much denser than that.
  - On a binning GPU that is a geometry and quad-overshading load before it
    is a fill load [I]. ⚑ I do not know the Adreno 540's sustained triangle
    rate in Chrome.
- **The aircraft.**
  - The F-35B's 3.05 ms at 1.02 MP becomes about 30–38 ms at 0.68–0.85 MP
    and 15×.
  - Its extra over the C172 becomes about 25–31 ms.
  - A settled C172, at 0.55 ms, becomes about 5.5–7 ms. So a settled scene
    may fit 60 fps on the GPU.
- **Overdraw may scale worse.** Apple's GPUs remove hidden surfaces before
  shading, as P-113 found. The Adreno does not, so overdraw-heavy work may
  scale worse than the benchmark ratio ⚑.
- **So "limited by the main thread" is an assumption.** The plan has no GPU
  track.

### 0.5 The 6× point is not an independent check [I]

- **It restates the assumption.** It is the same M5 main thread, slowed down.
  Multiplying its 24 ms by 10/6 restates the ×10 assumption.
- **Throttling leaves things out.**
  - DevTools CPU throttling slows the page's main thread.
  - It does not slow Chrome's GPU process. I could not confirm whether it
    slows workers ⚑.
  - So it models neither the GPU process's share of the four fast cores nor
    contention from workers.
- **It may be a third path.**
  - 4.2 does not state its backend, and the M5 defaults to WebGPU.
  - If it was WebGPU, its per-draw costs come from neither of the two WebGL2
    paths.

### 0.6 A quarter of the main thread lies outside the sections, and nobody owns it [I]

- **The size.**
  - 348 ms/s of tasks at 60 fps is 5.8 ms a frame. The sections hold 4.28 ms.
  - The 1.5 ms left over is 26%.
  - At ×10 it is about 15 ms on an SD835, more than the whole budget. No H2
    option targets it.
- **What is in it.**
  - It holds garbage collection, worker messages, style and layout, and the
    compositor commit.
  - Layout and message handling may scale worse than ×10 on a phone [G].
- **So the main thread has four blocks, not three:**
  - render, about 1.9 ms;
  - the map, about 1.7 ms with both updates;
  - the unowned 1.5 ms;
  - the flight's own work, about 1.0 ms.

### 0.7 At 30 fps, per-second work does not halve [I]

- **Per-second work.** Some work is set per second, not per frame:
  - physics, at a fixed 60 steps a second;
  - the 100 ms map jobs;
  - streaming: decoding, worker messages and mesh rebuilds.
- **At 30 fps, each frame carries twice its share.**
- **The size.**
  - At 4×, map updates and physics alone are about a third of the busy time
    [I].
  - With that share, a frame at 30 fps costs about 1.35× the 60 fps
    per-frame figure.
  - So an even 30 fps needs about a 2–2.8× cut, not 1.5–2×.
- **Report both.** Report results in ms per second (busy fraction) as well
  as in ms per frame.

### 0.8 Smaller points

- **Most Galaxy S8s are not Snapdragon** [K, from memory].
  - Outside North America, China and Japan, the S8 shipped with an Exynos
    8895 and a Mali-G71 GPU.
  - Buy an SM-G950U, U1 or W, an SC-02J or SCV36, or an SM-G9500 or G9508.
  - Check `chrome://gpu` on arrival.
- **The Galaxy S8 is frozen on Chrome 138** [K].
  - Chrome 139 needs Android 10, and the S8 ends at Android 9. So it gets no
    further Chrome fixes.
  - The Pixel 2 (Android 11) and the OnePlus 5 (Android 10) still update.
  - Profile the Pixel 2 first.
- **L3's sticky Babylon offset does not stop the uploads** [K].
  - `GetOffsetMatrix` copies the matrix's `updateFlag`. Then
    `OffsetWorldToRef` calls `markAsUpdated`, whether or not the offset
    changed.
  - So while the override is installed, every bound mesh uploads its mesh
    UBO on WebGL2.
  - Only creating the engine without the override stops this (H2,
    "Not yet: A").
- **A's rounding is below a millimetre in metres, but not in pixels** [I].
  - Without Babylon's offset, the GPU computes world positions in float32, up
    to R from the anchor.
  - At R = 4 km the step is 2⁻¹² m, or 0.24 mm.
  - For a cockpit edge 0.5–1 m from the eye, that is about 0.2–0.8 px. It
    changes every frame as the aircraft moves, which shows as shimmer on
    edges without MSAA.
  - R ≤ 1 km brings it to 0.2 px or less.
- **P-072 was rejected where the budgets did not bind.**
  - On a phone where they do bind, two updates a frame can double the
    budgeted map work.
  - That is new evidence for a re-test. Better, give both updates one
    budget a frame.
- **Automatic detail (P-157) confounds A/B arms.**
  - The slower arm gets coarser map detail, so less work, and the two arms
    converge.
  - Pin the detail level in every A/B. Let it run only in acceptance runs.
- **Do not time the dev server.**
  - In dev, cross-origin isolation is off unless `FOSS_EARTH_ISOLATION` is
    set (`fly/vite.config.ts:309–310`).
  - It is also a development build.
  - Time a production build instead, and assert `crossOriginIsolated` in the
    session log.

## 1. H0: the target

### Verdict

Commit to an even 30 fps on SD835 phones. Commit to 60 fps from Adreno
6xx-class phones up: 2019 and later, where Android 12 also brings WebGPU.
Keep 60 fps on an SD835 as a stretch goal for settled scenes only.

The 3.5–5× cut is a floor. The arithmetic leaves out four things:

- the 100 ms jobs that set p95;
- a GPU about 15× slower than the M5's;
- the quarter of the main thread outside the sections;
- per-second work, which does not halve at 30 fps.

Even 30 fps in streaming flight may also need L10 or rendering in a worker.
[I]

I found no published frame rates for WebGL map or game engines on Adreno 5xx
phones, so I can cite none. That absence is weak evidence either way.

**Acceptance.** Measure each scenario: the C172 and the F-35B, streaming and
settled. Use 0.68 MP and the last 5 minutes of a 20-minute uncooled soak at
20–25 °C.

| Tier | Frames on time | p95 | p99 | Main thread p95 |
| --- | --- | --- | --- | --- |
| SD835, 30 fps | ≥ 97% | ≤ 33.4 ms | ≤ 50 ms | ≤ 24 ms |
| Adreno 6xx and up, 60 fps | ≥ 97% | ≤ 16.8 ms | ≤ 33.4 ms | ≤ 11 ms |

### 1.1 The projection behind the verdict

This is a projection to check against the phone, not a fact. It covers a
C172 in streaming flight, as the mean main-thread time a frame at today's
60 fps mix [G].

| Block | M5 1× (ms) | Factor | SD835 (ms) |
| --- | --- | --- | --- |
| Draw submission | 0.95 | ×7–15 ⚑ (UBO path) | 7–14 |
| Active-mesh evaluation | 0.55 | ×10 | 5–6 |
| Rest of render | 0.4 | ×10 | 4 |
| Map, both updates | about 1.7 | ×8–12 | 14–20 |
| The flight's own work | about 1.0 | ×10 | 9–10 |
| Sky | 0.06 | ×10 | 0.6 |
| Outside the sections | 1.5 | ×7–13 | 10–20 |
| **Mean a frame** | **about 6.2** | | **50–75 (13–20 fps)** |
| Added at p95 by the 100 ms jobs | | | 15–25 |
| GPU, globe pass | 1.9–2.7 | ×7.5–15 | 10–37 |

- **The sources.** The sums use 4.1's sections plus 4.2's time outside the
  sections. So they come out a little above the prompt's 5.8 ms.
- **The 30 fps threshold.**
  - By 0.7, the prompt's 28 ms for an even 30 fps needs this table's mean at
    about 20 ms or below. That still compares means.
  - The acceptance asks for a main-thread p95 of 24 ms at 30 fps. If p95
    sits 10–30% above the mean once the 100 ms jobs are spread out, that
    needs this table's mean at about 14–16 ms [I].
  - 60 fps needs 12 ms at p95, so a mean of about 9–11 ms.
- **The acceptance's main-thread limits** leave a quarter to a third of each
  frame for input, Chrome's commit and scheduling jitter [G].

## 2. H1: planning without ground truth

### Ranked options

#### 1. Own phones and a session kit

- **What.**
  - Buy a Pixel 2 now. It has current Chrome, and Perfetto on Android 11.
  - Then buy a Snapdragon Galaxy S8, which is frozen on Chrome 138.
  - Build a session kit:
    - **Build.** A production build (`npm run build`, then `npm run preview`).
    - **Connection.** The phone reaches the build over USB with
      `adb reverse tcp:<port> tcp:<port>`, at
      `http://localhost:<port>/fly/`. Localhost is a secure context, so the
      service worker can register and isolate the page. ⚑ Check that the
      preview serves it the way GitHub Pages does.
    - **Driver.** `scripts/profile-flight.mjs`, adapted to drive the phone's
      Chrome over CDP after
      `adb forward tcp:9222 localabstract:chrome_devtools_remote`. ⚑ Check
      which of its CDP calls work on Android Chrome.
    - **Session log.** It records:
      - `crossOriginIsolated` and the number of decode workers;
      - `chrome://gpu`'s renderer string, ANGLE backend and command decoder;
      - Babylon's `supportsUniformBuffers`.
  - Many arms need no code, because they are already URL settings:
    - `set.map.loader.decodeWorkers` (0–16);
    - `set.map.terrain.tileSegments` (8–256);
    - `set.map.terrain.reselectWhileMoving`;
    - `set.map.imagery.selectionTimePerFrame`;
    - `set.map.terrain.meshRebuildTimePerFrame`;
    - `set.osfs.renderer.attitudeIndicator`.
- **Gain.** None by itself. It decides the order of 20–40 ms of options.
- **Confidence.** High that nothing else substitutes for it.
- **Cost.** S.
- **Exactness.** Not applicable.
- **Cheapest experiment.** The first session, below.
- **Kill result.** None. If no phone can be bought, run the same kit on a
  farm (option 4) and expect noisier numbers.

#### 2. An M5 arm on the phones' uniform path

- **What.** Run the existing desktop profiles with UBOs on: set
  `engine.disableUniformBuffers = false` before the first material, or use
  an Android user agent. Fly the C172 in streaming flight at 1× and 4×, and
  count `bufferSubData` calls a frame.
- **Gain.** None by itself. It shows how much of 4.1 changes on the phones'
  path, on the CPU side.
- **Confidence.**
  - High that it is cheap and informative.
  - Low that Apple's driver costs predict an Adreno's.
- **Cost.** S, about an hour.
- **Exactness.** Not applicable.
- **Cheapest experiment.** The arm itself.
- **Kill result.** This would kill the concern in 0.1 on the CPU side:
  - draw time with UBOs on within 10% of the time with UBOs off;
  - fewer than 50 uploads a frame.

#### 3. A calibration suite of real-code kernels

- **What.** Kernels taken from the app's own code, run on both machines:
  1. terrain and imagery selection, replayed over a recorded flight path
     (JavaScript);
  2. a loop of JSBSim C172 steps (WebAssembly);
  3. **a Babylon draw matrix:** 220 terrain tiles at a 1 × 1 px viewport.
     The variables are UBOs on or off, the world moving or still, and one
     material per tile or one shared material;
  4. the same 1.8 M triangles at 1 × 1 px against the full viewport, and at
     32 segments, to separate geometry from fill;
  5. the terrain shader full-screen, with `textureGrad` against `textureLod`
     ⚑ (the Adreno 5xx gradient rate);
  6. the plume at 32, 16 and 8 samples;
  7. `bufferSubData` against `uniform*`, and a `texSubImage2D` of a 256-px
     tile;
  8. the HUD's style and layout with the canvas-size read, and a
     garbage-heavy allocation loop.
- **Gain.** A factor for each kind of work, CPU and GPU, to project desktop
  profiles with.
- **Confidence.** Medium. Kernels miss interactions: contention, heat and
  caches.
- **Cost.** M, about a week in the flight app alone.
- **Exactness.** Not applicable.
- **Cheapest experiment.** Kernels 3 and 4 first. They answer the two
  largest unknowns in 20 minutes.
- **Kill result.** If all CPU kinds fall within ×8–12 of each other, use one
  factor and stop adding kernels.

#### 4. A device farm, for correctness only

- **What.** Run the kit's correctness page on a farm's Adreno 5xx, Adreno
  6xx and Mali devices. It checks:
  - whether UBOs draw correctly;
  - shader compile errors;
  - WebGL2 on an `OffscreenCanvas` in a worker;
  - context loss and restore.
- **Gain.** None in ms. It prevents shipping a path that draws wrongly.
- **Confidence.** Medium. A farm controls neither heat nor background load,
  so its timings are of little use ⚑.
- **Cost.** S–M.
- **Exactness.** Not applicable.
- **Cheapest experiment.** One run on ten devices.
- **Kill result.** The farm cannot run the page unattended and return its
  log.

### The numbers that would change the order of the plan

1. **GPU- or CPU-bound**, at 0.68 MP in C172 streaming flight. If the GPU
   frame is over 25 ms, GPU work comes before every H2 option.
2. **Main-thread µs a draw** on the UBO path: moving against still, and
   per-tile against shared material.
   - Under 15 µs, draws are not the problem.
   - Over 40 µs, the uniform path and one terrain material come first.
3. **The share of p95 frames that contain a 100 ms job.** Over half, and the
   cadence fix comes first.
4. **Main-thread time outside the sections.** Over 8 ms, and finding out what
   it is comes before any architecture.
5. **Main-thread section times with 7 against 2 decoders** while streaming.
   More than 10% apart, and F5 ships now.
6. **Sustained over peak** after a 20-minute soak. Under 0.7, and the 30 fps
   tier is settled.

### The first two-hour session

Fly the C172 in streaming flight unless a row says otherwise. Pin automatic
detail in every arm.

| Minutes | What to do | What it answers |
| --- | --- | --- |
| 0–10 | Open the kit. Capture `chrome://gpu`: renderer, ANGLE backend, command decoder, WebGL2 extensions and limits. Check what `adb shell` can read: `/sys/class/kgsl/kgsl-3d0/gpubusy` and `gpuclk`, `cpufreq` and the thermal zones ⚑ (readability differs by device) | Which signals exist |
| 10–30 | Kernels 3, 4, 7, 2 and 1, cold | Factors for each kind of work |
| 30–45 | Baseline after a 5-minute warm-up: a 60 s capture with the frame profiler; a DevTools trace including the GPU process; counters for draws, triangles, GL calls and uploaded bytes | Sections, time outside them, the GPU process's load |
| 45–70 | ABBA arms with an A/A control: canvas at 1.5 against 0.75 device pixels per CSS pixel; tile segments 64 against 32; draws made no-ops by a debug wrapper; UBOs on against off; a fixed 4 ms busy-wait added to the main thread. Log fence lag throughout | GPU- or CPU-bound; cost a draw; slack |
| 70–85 | Decoders 7 against 2; attitude indicator on WebGL2 against Canvas 2D; HUD hidden; the canvas size from a `ResizeObserver`, if built | Contention; the second context; the DOM |
| 85–100 | F-35B: plume at 32, 16 and 8 samples, and off; the exhaust CPU sections | The plume's share of the GPU |
| 100–120 | Start a 20-minute uncooled soak with logging, and leave it running | Sustained over peak |

### Telling GPU-bound from CPU-bound without timer queries

- **The slack probe** is the most robust signal [I].
  - Add a fixed busy-wait, 2–4 ms, to the main thread every frame.
  - If the frame interval does not move, the main thread had slack.
    Something else sets the pace: the GPU, the GPU process or the compositor.
  - If the interval grows by the busy-wait, the main thread was the limit.
- **Load probes.**
  - Cut only GPU work: the render scale for fill, tile segments for
    geometry.
  - Cut only the GL work: a debug wrapper that turns `drawElements` into a
    no-op keeps Babylon's CPU path whole. It is a measuring instrument, not
    shipped code.
  - Whichever cut moves the interval names the limit.
- **Fence lag.**
  - After the frame's last draw, insert a `fenceSync`.
  - On later frames, poll it with a timeout of 0, and count the frames until
    it signals.
  - Its status advances only between tasks, so the resolution is one frame
    ⚑.
  - Two or more frames of lag means that the GPU or the GPU process is
    behind.
- **Traces.**
  - A DevTools trace over CDP shows the GPU process's main thread.
  - Perfetto shows CPU frequency, scheduling, and each thread's runnable time
    (on Android 9, enable it with `persist.traced.enable`). On some devices it
    also shows GPU frequency ⚑.
  - I found no evidence either way that Android GPU Inspector's counters
    work on Adreno 5xx ⚑.
- **kgsl `gpubusy`**, if it can be read without root ⚑.

### Projecting a desktop profile onto the phone

- **Classify.** Sort each section's work by kind: scalar JavaScript, code that
  allocates heavily, WebAssembly, GL calls, DOM and layout, garbage collection.
- **Project.** A section's phone time is the sum, over kinds, of its M5 time
  of that kind × that kind's factor.
- **Check.** Compare the projection with the phone's own sections.
  - Accept the model if it lands within ±25% for each section and ±15% in
    total.
  - Otherwise, rank options from phone A/Bs only.
- **Keep it current.** Refit the factors after each session. That lets a new
  option be ranked before the next session.

### Thermal throttling

- **For A/B arms:**
  - put the phone on a stand with a fan;
  - log CPU and GPU frequencies;
  - after a 5-minute warm-up, run ABBA arms of 60–90 s, with an A/A pair in
    each session;
  - discard any pair whose mean big-core frequency differs by more than 10%.
- **For acceptance:**
  - no fan, 20 minutes, with the room at 20–25 °C;
  - fixed screen brightness, and the battery above 50%;
  - `adb` over Wi-Fi, so that the phone does not charge, which heats it;
  - report the last 5 minutes.
- **Log** the battery temperature (`dumpsys battery`). On Android 10 and later
  also log `dumpsys thermalservice` ⚑. That excludes the S8 on Android 9.

## 3. H2: the main thread's architecture

### Facts that size the options [K]

- **Tile world matrices are not frozen in flight.**
  - `freezeWorldMatrix()` runs only when a tile has no `worldRoot`
    (`foss-earth/engine/src/babylon/terrainMesh.ts:156–160`).
  - Under `world-shift`, every tile recomputes its world matrix every frame.
- **Every draw rebinds its whole material.**
  - One `StandardMaterial` a tile makes `isCachedMaterialInvalid` true on
    every draw.
  - So each draw binds the view, the projection, the eye, the three plugins
    and the textures again.
- **Only `world` and four imagery vec4s differ between tiles.** The vec4s are
  `imageryPatch`, `imageryTable`, `imageryAtlasInfo` and `imageryFallback`
  (`foss-earth/engine/src/babylon/imagery/imageryMaterialPlugin.ts:259–268`).
- **Babylon's bounding work is lazy.**
  - `_afterComputeWorldMatrix` only sets a dirty flag
    (`bjs/Meshes/abstractMesh.js:1420–1426`).
  - `alwaysSelectAsActiveMesh` skips the mesh's frustum test
    (`bjs/scene.js:3857`). It also forces the sub-mesh past its own test
    (`forcePush`, `bjs/scene.js:3917, 3548`).
  - So with that flag no tile computes its bounding box unless something asks
    for it.
  - Picking still works, because `getBoundingInfo()` recomputes a dirty box
    on demand. That matters: flight queries the tiles through picking
    (`foss-earth/engine/src/babylon/tileHeightProvider.ts:41`).
- **`freezeActiveMeshes` is not worth it in flight.**
  - It still calls `computeWorldMatrix()` on every frozen mesh each frame.
  - It must be frozen again whenever the tile set changes, and freezing waits
    for readiness.
- **`performancePriority` adds little.**
  - `skipPointerMovePicking` is already set.
  - The rest skips the clear, which on a tiler can force tile loads ⚑.
  - It also skips the frustum test for every mesh, the aircraft included.
- **`doNotSyncBoundingInfo` would break picking.** It leaves boxes stale, and
  `alwaysSelectAsActiveMesh` already avoids the work.

### Ranked options

#### 1. Fix the uniform path (engine)

The first experiment on the phone. It comes in two parts.

**(a) A setting `renderer.uniformBuffers` (auto, on or off), and an arm with
UBOs off on the phone.**

- **Gain.** Anywhere from 2 ms lost to 5 ms saved: the sign is unknown [G].
  - With UBOs off, each draw sends the values that differ from the previous
    draw as `uniform*` calls. That is at least the world matrix and the
    tile's imagery values; the effect's value cache drops the rest.
  - With UBOs on, each draw sends two whole-buffer `bufferSubData` calls and
    binds the buffers.
  - The GPU process and the driver must then update buffers the GPU may still
    be reading ⚑.
- **Confidence.** Low.
  - There are no Adreno data.
  - Babylon's own exceptions were for slow loading (Mac) and missing meshes
    (Chrome 120–129 Mobile), not throughput.
- **Cost.** S.
- **Exactness.** Bit-identical expected: the same float32 values reach the
  same arithmetic. Only the declarations differ ⚑.
- **Cheapest experiment.**
  - Kernel 3 and the in-flight arm in session 1.
  - A visual check that every mesh draws with UBOs on (the Chrome 120–129
    bug).
- **Kill result.** Less than 1 ms between the arms. Then leave the default.

**(b) If UBOs stay on: one shared UBO a frame for the terrain plugins'
frame values.**

- **What.**
  - The values are: the light centre minus the eye, the local lights, the
    region highlight, the sun and the moon.
  - The UBO is declared through the plugin's `getUniformBuffersNames` and
    bound in `hardBindForSubMesh` ⚑ (how cleanly Babylon's plugin API binds
    an external buffer).
- **Gain.** −1 to −4 ms, from about 220 fewer `bufferSubData` calls a moving
  frame [G].
- **Confidence.** Medium-low.
- **Cost.** M.
- **Exactness.** Bit-identical: the same float32 values reach the same
  arithmetic. Prove it with a differential test and a mutant.
- **Cheapest experiment.** Count uploads a frame on the M5's phone-path arm,
  before and after. They should drop by the number of drawn tiles. Then time
  it on the phone.
- **Kill result.** Under 0.5 ms on the phone.

#### 2. Fix the 100 ms cadence (engine)

- **What.** Three settings:
  - stagger the three 100 ms jobs onto different frames: terrain
    reselection, imagery restart and the readout;
  - give both map updates one budget a frame, instead of one each;
  - make terrain selection resumable within a budget, as imagery selection
    already is.
- **Gain.**
  - p95: −10 to −25 ms.
  - Mean: −2 to −6 ms [I, from 0.2 and 0.3].
- **Confidence.** Medium. The mechanism is in 4.1 and in the code; its size on
  a phone is projected.
- **Cost.** S for the stagger and the shared budget; M for resumable terrain
  selection.
- **Exactness.** A trade in timing: while the view moves, tiles arrive a few
  frames later. Visibly equivalent [I]. Behind settings.
- **Cheapest experiment.**
  - Today, on the M5 at 4× and 6×: the per-frame series, split by jobs (0.3).
  - Then the same on the phone.
- **Kill result.** Under 30% of the phone's p95-or-worse frames contain a
  100 ms job.

#### 3. One terrain material, with culling in the engine (engine)

- **What.**
  - **One material.** All terrain tiles share one `StandardMaterial` with
    the three plugins.
    - The imagery plugin sets each tile's four vec4s in `hardBindForSubMesh`,
      as uniforms outside the material UBO.
    - ⚑ How Babylon handles such loose uniforms with UBOs on. On WebGPU they
      go into its "LeftOver" buffer.
  - **Culling.** The presentation candidate provider
    (`foss-earth/renderer/src/babylon/presentationCandidates.ts`) culls tiles
    against the frustum.
    - It works in the globe's double-precision frame, from each tile's static
      bounds, and it is conservative.
    - It sets `alwaysSelectAsActiveMesh` on tiles, so Babylon skips their
      boxes and frustum tests.
  - **Draw order.** Keep the old order: sort candidates by their old material
    order. Depth ties then resolve as before.
- **Gain.** −5 to −9 ms [G]. It removes:
  - the material rebind on about 220 draws;
  - the material uploads;
  - the bounding work on about 336 active tiles.
- **Confidence.** Low-medium. It depends on the split of a draw's cost, which
  kernel 3 measures.
- **Cost.** M.
- **Exactness.** Bit-identical if the cull is conservative and the order is
  kept. A tile drawn outside the frustum produces no fragments.
- **Cheapest experiment.** Kernel 3 on the phone: one material per tile
  against a shared material, for 220 meshes at 1 × 1 px.
- **Kill result.** It saves under 10 µs a draw, which is under 2 ms a frame.

#### 4. Take selection off the critical path (engine)

- **What.** Choose by measurement.
  - **The measurement.** The selector logs, for each reselection, the nodes
    it visited and the nodes whose decision changed since the previous cut.
    Log recorded flights:
    - the C172 at 60 m/s and 1 km;
    - the F-35B at 250 m/s, low.
  - **Under 10–20% changed:** incremental selection from the previous cut.
    It is exact: a differential test checks the cut against the full
    traversal.
  - **Otherwise:** a worker that reads the shared heights, one frame old.
    That is visibly equivalent, so it goes behind a setting.
- **Gain.** −4 to −8 ms of mean [G], beyond what option 2 already takes from
  p95.
- **Confidence.** Low-medium.
- **Cost.** M for incremental selection; L for a worker.
- **Exactness.** Bit-identical (incremental) or visibly equivalent (worker).
- **Cheapest experiment.** The decision-change log, on the M5, today.
- **Kill result.** After option 2, selection takes under 3 ms a frame on the
  phone.
- **GPU feedback (L4).**
  - On WebGL2, L4 draws the terrain a second time. At today's cost a draw,
    those 220 extra draws take about 4–9 ms of main thread on an SD835 [I].
  - So keep L4 for WebGPU, or for after option 3 or L10.

#### Not yet: A, a still world

- **Gate it with a ceiling arm on the phone first.**
  - A debug switch in the flight app stops updating `world-shift` in flight.
    The view is then wrong, but the work is right.
  - Read only the `render` section, because a still view also stops the
    map's 100 ms jobs.
  - Run it twice: as it is, and with Babylon's floating origin off (below).
    The second run is A's real ceiling.
- **Only route 2 works.**
  - Create the engines with `useHighPrecisionMatrix: true` instead of
    `useLargeWorldRendering` (`bjs/Engines/abstractEngine.js:1121–1123`), and
    create no scene with `useFloatingOrigin`.
  - Then the override is never installed (`bjs/scene.js:1520–1521`), and
    `floatingOriginOffset` is zero (`bjs/scene.js:2213–2214`). The plugins'
    eye-relative values stop changing.
  - The override patches prototypes, so it is all or nothing for the page.
  - **Route 2 alone is safe today.** The flight app's own origin keeps the eye
    within tens of metres of the scene origin. The globe's own app, which
    flies across the globe, keeps `useLargeWorldRendering`, so this is a
    setting a host chooses [I].
- **Then:**
  - a flight-app anchor with R ≤ 1 km;
  - `freezeWorldMatrix` on the tiles;
  - the lighting values out of the material UBO (option 1b). Otherwise the
    sun and the lamps still dirty every tile's material.
- **Gain.** −3 to −7 ms before option 3, and −2 to −4 after it [G].
- **Confidence.** Low.
- **Cost.** L. The flight app has many consumers of its origin: cameras,
  compass, attitude views, exhaust, trails, audio, overlays and the drone
  mode.
- **Exactness.** Sub-pixel only with R ≤ 1 km (0.8). Otherwise there is
  visible shimmer near the camera.
- **Cheapest experiment.** The ceiling arm.
- **Kill result.** A ceiling under 3 ms on the phone.

#### Last: D, rendering in a worker (C3)

- **Gain.** Up to the smaller thread's share: −8 to −15 ms of frame time if
  the threads balance [G].
- **Confidence.** Low.
  - ⚑ I found no evidence either way that WebGL2 on an `OffscreenCanvas` in a
    worker is reliable in Chrome on Android 9–11 with an Adreno 540.
  - Chrome has supported WebGL in workers since version 69.
- **Cost.** XL.
- **Exactness.** Visibly equivalent: the picture shows the flight state one
  frame later [I].
- **Cheapest experiment.** A 30-minute soak, on each phone, of a minimal
  Babylon WebGL2 scene in a worker, with the tab sent to the background and
  context loss forced.
- **Kill result.** Any of these, under trivial load:
  - a crash;
  - an unrecovered context loss;
  - worse pacing than a canvas on the main thread.

### Which combinations reach 28 ms and 12 ms

My estimates for each step [G]. Mean is in ms a frame at today's mix. The
gains overlap, so they do not add exactly.

| Step | Owner | Mean gain | p95 gain | Exactness |
| --- | --- | --- | --- | --- |
| fork.22 | Flight app | 0.5–1 | | Bit-identical |
| 1. Uniform path | Engine | −2 to +5 ⚑, then 1–4 | | Bit-identical ⚑ |
| 2. 100 ms cadence | Engine | 2–6 | 10–25 | Visibly equivalent |
| Outside the sections: DOM containment, size from a `ResizeObserver`, allocations | Both | 3–8 | | Mostly bit-identical |
| 3. One terrain material and engine culling | Engine | 5–9 | | Bit-identical |
| 4. Selection off the critical path | Engine | 4–8 | | Bit-identical or visibly equivalent |
| HUD step 3 and other small flight items | Flight app | 0.5–1.5 | | Bit-identical |
| **Together** | | **about 16–36** | | |
| A, a still world | Both | 2–4 after step 3 | | Sub-pixel |
| L10, one terrain grid | Engine | 8–15 | | Quality trade |
| D, rendering in a worker | Both | Frame near the larger thread | | Visibly equivalent |

- **28 ms (an even 30 fps).**
  - Removing 16–36 ms from a projected 50–75 ms leaves 14–59 ms at the
    extremes. Most of the gains are costs a draw or a node, so they grow with
    the starting time. The likely band is about 25–45 ms.
  - By 1.1, an even 30 fps needs a mean of about 20 ms, and the acceptance
    about 14–16 ms.
  - So steps 1–4 alone probably fall short. They reach 20 ms only if the
    phone measures at the low end of the projection and the gains come in at
    the high end.
  - The rest must come from trades behind settings (H3), such as coarser map
    detail, or from L10 or D.
  - If session 1 puts today's mean above 45 ms, start L10's grid and D's
    reliability probe in week 2, not later. My projection says it will.
- **12 ms (60 fps).** It needs all of these:
  - L10;
  - selection in a worker or on the GPU;
  - D, to split the rest over two cores;
  - a GPU frame of 12 ms or less, from a render scale of about 0.5–0.7 and
    L10's continuous detail.

  That is months of work, and still uncertain.
- **The order.**
  - Measure first.
  - Then options 1–4, in parallel where the owners allow.
  - A only if its ceiling clears 3 ms.
  - L10 and D by the gate above.
- **Critique of the lean.**
  - Its step 3 is the one I would move.
  - A is the flight app's largest refactor. Its route 1 does not save the
    uploads.
  - The exact engine changes give more for less.
  - Render bundles need WebGPU, which the target phones lack. Any of options
    1–4, not only A, makes D's worker cheaper.

### The direct questions

- **Are per-mesh UBO uploads a known pathology on Adreno 5xx or under ANGLE?**
  - I found no Qualcomm or ANGLE document that names one. Qualcomm's shader
    guide says only to keep UBOs small.
  - The general mobile advice is not to update a buffer the GPU may still be
    reading.
  - So it is unknown ⚑. Kernel 3 answers it in minutes.
- **`disableUniformBuffers`, or fewer and larger UBOs?** My guess [G]:
  - fewer and larger buffers win in the GPU process and the driver;
  - fewer calls win on the main thread.
  - Options 1b and 3 give both, without having to choose.
- **Is WebGL2 on an `OffscreenCanvas` in a worker reliable** on Android 9–11
  with an Adreno 540? Unknown ⚑. The probe under D answers it.
- **What to measure first to choose a selection design.** Three things:
  - the decision-change fraction (option 4);
  - the selection's share of the phone frame after option 2;
  - the cost a draw, which prices L4's extra pass.

## 4. H3: admitting changes that are not bit-identical

### Ranked options

#### 1. A tolerance test on one device (L25)

- **What.**
  - **Compare on one device.** Compare the shipped default against the
    candidate on the same device and build. Never compare images across
    GPUs: only the verdicts travel between machines. That makes it stable
    across GPUs whose derivatives differ.
  - **Fixed, settled views:**
    - the runway;
    - the first-person cockpit;
    - a chase view at 300 m;
    - cruise at 3 km, and at 10 km;
    - a grazing horizon;
    - mountains and a coast;
    - night with lamps;
    - the F-35B plume, near and far.
  - **Metrics:**
    - FLIP mean and p99.9, with a heatmap;
    - for terrain changes, vertex height differences (maximum and p99, in
      metres) and their projected screen displacement (in px).
  - **Limits.** Set them once, before the first candidate. Calibrate them on
    two anchors that the owner approves once:
    - a change known to be invisible, such as P-113's 0–5 pixels at depth
      ties;
    - a change known to be visible.
  - **What the owner sees.** The worst crop, side by side, and a pass or a
    fail. Not an average.
- **Gain.** None in ms by itself. It unlocks most of the remaining
  10–30 ms, which sits behind settings [G].
- **Confidence.** High that it is needed; medium on where the limits fall.
- **Cost.** S–M, flight app.
- **Exactness.** Not applicable.
- **Cheapest experiment.** Run it on the two anchors and on an A/A pair.
- **Kill result.** Either of:
  - it cannot separate the two anchors;
  - an A/A pair does not come out at zero.

#### 2. A motion test

- **What.**
  - **Deterministic sequences:**
    - a recorded input path;
    - fixed physics steps;
    - frames rendered at fixed simulated times.
  - **Time budgets make frames depend on timing.** So run it two ways:
    - for exact replays, count work instead of timing it, or let the map
      settle before each frame;
    - for popping under real budgets, use statistics over several runs.
  - **Metrics:**
    - popping: tile switches a second, and their screen-space error at the
      switch, from the selection log;
    - flicker: frame-to-frame FLIP of the candidate against the base's;
    - for A, the cockpit's edge displacement from frame to frame.
  - Run GPU-dependent items on the phone: `mediump` and the plume.
- **Gain.** It unlocks the trades in timing and rate: H2's option 2, the
  optics cadence and half rate.
- **Confidence.** Medium.
- **Cost.** M.
- **Exactness.** Not applicable.
- **Cheapest experiment.** Today's 100 ms reselection against 200 ms. The
  test must rank them.
- **Kill result.** Run-to-run noise is larger than the effect of that change.

#### 3. The phone profile as one decision

- **What.**
  - A named bundle, such as `?profile=phone-2017`, that expands into
    individual `set.` keys.
  - One decision record. For each key it gives the gain on the phone, the
    tolerance result, and how to revert that key alone.
  - The governor (H5) may only move actuators inside the accepted bundle.
- **Gain.** None in ms. It turns 8–12 decisions into one.
- **Confidence.** High.
- **Cost.** S.
- **Exactness.** Each key keeps its own class.
- **Cheapest experiment.** Show the owner a mock record before any item is
  ready.
- **Kill result.** The owner prefers to decide item by item.

#### 4. Make items exact instead

- **Exact by construction:**
  - **Incremental selection** gives the same cut (H2, option 4).
  - **One terrain material and the shared UBO a frame** are exact if the draw
    order is kept.
  - **Plume envelope rejection.**
    - Rays that miss the envelope return what the full loop returns when every
      sample has zero density. Samples inside keep their positions.
    - Exact on the same GPU if the loop's arithmetic is unchanged ⚑. A
      compiler may reorder a restructured loop.
  - **Rust optics**, exact only if they use V8's own `Math` routines.
    - V8 ports fdlibm; Rust's `libm` is a different port.
    - So port V8's routines into the Rust code.
  - **`disableUniformBuffers`.** Expected exact ⚑.
- **Cannot be made exact:**
  - A (float32 rounding moves);
  - the half-resolution plume, sample counts and `mediump`;
  - L10.
- **Gain.** Moves items from the owner's queue to the default.
- **Confidence.** Medium.
- **Cost.** Varies.
- **Exactness.** Bit-identical by construction.
- **Cheapest experiment.** The differential test and its mutant, for each
  item.
- **Kill result.** The differential test fails on any view.

## 5. H4: the F-35B

### Sizes on an SD835 [I]

- **GPU.** The F-35B adds about 25–31 ms of GPU over the C172 (0.4).
- **Exhaust CPU.** About 5–9 ms a frame.
- **Render CPU.** Up to 22 ms by the 5 November estimate. It is lower since
  P-139 instanced the flaps.

At 30 fps, with the globe pass brought to about 20 ms, the F-35B's extra must
fit in about 6–8 ms: a 3–5× GPU cut [I]. At 60 fps it cannot fit beside the
globe.

### Ranked options

#### 1. Plume: exact envelope rejection, then no fragment-depth write (flight app)

- **What.**
  - **Exact rejection.**
    - Rays that miss the plume's envelope exit at once. That covers the box's
      empty corners, 20–30% of covered pixels.
    - Inside, skip the samples whose density is exactly zero, without moving
      the others.
    - Unlike prompt 07's clipping, this keeps the sample positions, so it can
      be the default.
  - **Prompt 07's step 1.** No fragment-depth write while depth occlusion is
    active. That lets the Adreno keep its low-resolution Z ⚑.
- **Gain.** −3 to −10 ms of GPU when the plume is large on screen [G].
- **Confidence.** Low-medium. There are no Adreno data.
- **Cost.** S–M.
- **Exactness.**
  - Rejection: bit-identical by construction ⚑ (the compiler).
  - Step 1: bit-identical if nothing drawn later tests against the plume's
    depth [I]. Check that.
- **Cheapest experiment.** The plume at 32, 16 and 8 samples, and off, on
  the phone (session 1).
- **Kill result.** Removing the plume altogether saves under 3 ms of GPU in
  the cockpit and chase views.

#### 2. A half-resolution plume with a depth-aware upsample (flight app)

- **Gain.** −50 to −70% of the plume's fragment cost [G].
- **Confidence.** Medium. It is standard practice for volumetrics on mobile
  GPUs.
- **Cost.** M.
- **Exactness.** A quality trade at edges. Behind a setting.
- **Cheapest experiment.** Render only the plume into a half-size target, as
  a debug setting, and compare.
- **Kill result.** It keeps 80% or more of the plume's cost. That would mean
  the pre-pass or the vertices dominate.
- **Next, in this order:**
  - samples in proportion to the ray's span;
  - `mediump`, judged on the phone, because only GPUs that honour it gain
    ⚑;
  - an analytic plume at a distance, when it covers fewer than a few thousand
    pixels.
- **The main depth buffer instead of a pre-pass.**
  - WebGL2 cannot sample the depth buffer it is drawing into.
  - Reusing the main pass's depth needs that pass in an off-screen target,
    plus a copy to the canvas. On a tiler that is a full-frame store and
    copy ⚑.
  - Worth it only if the scene already renders off screen.
  - Otherwise draw the pre-pass at the plume's half resolution.

#### 3. Exhaust CPU: optics cadence, Rust, and reused depth candidates (flight app)

- **Optics cadence.**
  - Compute the field every 2nd to 4th frame and blend.
  - −1 to −3 ms on the phone [I]. The optics and the field geometry take
    13–22 ms/s on the M5 after the optics cut, which is 2–4 ms a frame on
    the phone. The cadence removes half to three quarters of it.
  - A quality trade: the field varies smoothly with engine state [I].
- **Rust, synchronous.**
  - Bit-identical, with V8's math ported.
  - −0.5 to −2 ms [G]. The optics alone are about 1.4–2.7 ms a frame on
    the phone.
  - Measure the optics on the phone before building it. The prompt's gate is
    0.25 ms of main-thread p95 saved per field.
- **Depth candidates.**
  - They take 18–30 ms/s on the M5, which is 3–5 ms a frame on the phone.
  - Reuse the set while the camera-to-aircraft relation and the moving parts
    are unchanged. That is exact if the reuse test is conservative.
- **A worker comes last.**
  - P-055 rejected the worker chosen from a microbenchmark.
  - A worker adds a frame of latency, and it competes for the four fast
    cores.
- **Confidence.** Medium for the cadence; low for Rust's size.
- **Cost.** S for the cadence and the reuse; M for Rust.
- **Cheapest experiment.** The exhaust sections on the phone (session 1,
  minutes 85–100).
- **Kill result.** Exhaust CPU under 2 ms a frame on the phone.

#### 4. Batch the 281 meshes at run time, by motion group (flight app)

- **What.**
  - At load, merge the static parts that share a material and a motion group
    into one mesh each. The asset file does not change.
  - Moving parts stay separate.
  - Ask the owner whether the ruling against merging covers merging at run
    time, which leaves the file intact.
- **Gain.** −3 to −8 ms of render CPU on the phone [G].
- **Confidence.** Low-medium. P-139 has already taken part of it.
- **Cost.** M.
- **Exactness.** Sub-pixel. Baking a part's local transform into float32
  vertices rounds them. Behind a setting.
- **Cheapest experiment.**
  - Count the F-35B's meshes and draws a frame on the M5's phone-path arm.
  - Then prototype the merge in a debug build.
- **Kill result.** Either of:
  - draws drop by less than half;
  - render CPU falls by less than 1 ms on the phone.
- **Alternatives.**
  - **A body-frame aircraft.** Put the aircraft's attitude into
    `world-shift`, so that the aircraft's root stays still and its parts can
    freeze. It is the opposite of A, where the world stays still. Choose one.
  - **Two cameras sharing one depth buffer**: one for the world, and one in
    the aircraft's frame, so that both stay still. XL and speculative ⚑:
    Babylon's clears with several cameras, and its evaluation for each
    camera.

## 6. H5: governors and pacing without GPU timers

**A constraint first.** The rule against silent downgrades limits what any
governor may do.

- It may only move actuators inside a bundle that the owner has accepted.
  P-157 already accepted automatic map coarsening and dynamic resolution.
- Dropping to 30 fps is a change of mode. Offer it, and remember a decline.
- Better still, choose the mode at start, by tier, and keep the runtime
  switch as a backup. A mode that flips in flight is worse than a steady
  30 fps.
- The tier can come from the WebGL renderer string (Adreno 5xx) ⚑ and a
  short benchmark at start.

### Ranked options

#### 1. Even half rate (flight app and engine)

- **What.**
  - **Physics.** It stays at 60 Hz. At 30 fps each frame runs exactly two
    steps, using prompt 12's snapping within 1 ms of the vsync-quantised
    interval.
  - **Input.** Inputs carry timestamps, and each is applied at the step whose
    time covers it. Half rate then adds no input quantisation to the
    physics.
  - **Presentation.** Present on every second vsync: the cap at 30, with the
    existing 1 ms tolerance
    (`foss-earth/renderer/src/renderScheduler.ts:106–108`). ⚑ This assumes
    that Chrome on Android delivers requestAnimationFrame at a steady 60 Hz
    under load.
  - **Time accounting** stays closed.
- **Gain.** The frame budget doubles to 33.3 ms. This is the plan's first
  deliverable for the SD835 tier.
- **Confidence.** High. It is the standard technique; Android's native Frame
  Pacing library does the same for games.
- **Cost.** M.
- **Exactness.**
  - The physics is bit-identical step by step.
  - The display is a quality trade: 30 fps.
- **Cheapest experiment.** With the cap at 30, count the frames with 0, 1 and
  3 steps, and plot the interval histogram. Do it on the M5 now, and later on
  the phone.
- **Kill result.** Either of:
  - more than 1% of frames run other than two steps;
  - the p99 interval exceeds 50 ms at trivial load.

#### 2. Signals and attribution (engine, with the flight app)

- **What.**
  - **Every frame:**
    - the requestAnimationFrame interval;
    - the app's own busy time, from the sections plus the callback's span;
    - a fence's lag in frames ⚑;
    - Long Animation Frame entries. They cover only frames over 50 ms, so
      they serve to attribute hitches, not to control.
  - **Every few seconds: a reference kernel,** a fixed 0.2 ms WebAssembly
    loop on the main thread. If it slows while the scene is unchanged, then
    either the clocks dropped (heat) or another thread took the core.
  - **A perturbation probe for the GPU.** Dither the render scale by ±5% for
    2 s. If the interval follows, the GPU sets the pace.
  - **Attribution:**
    - **The main thread** if busy ≥ interval − 2 ms.
    - **The GPU** if busy is lower, the fence lags by a frame or more, and the
      probe responds.
    - **Otherwise the GPU process or the compositor.** No actuator but the
      frame rate addresses those.
- **Gain.** None by itself. It keeps the actuators from fixing the wrong
  bottleneck.
- **Confidence.** Medium. Fence lag on Android is unproven ⚑.
- **Cost.** M.
- **Exactness.** Not applicable. The probe's dither is an output change
  inside the accepted bundle.
- **Cheapest experiment.** Session 1's attribution arms, with the signals
  logged. Check that the signals name the same bottleneck as the arms.
- **Kill result.** For fence lag: it does not separate the GPU-bound arms from
  the CPU-bound ones. Then drop it and keep the probes.

#### 3. One supervisor, one actuator at a time (engine)

- **What.**
  - **Ownership.** The supervisor owns the existing automatic map detail and
    dynamic resolution, so that they cannot fight.
  - **Modes.** 60 or 30 fps, with at least 10 s of dwell and with
    hysteresis.
    - Offer 30 fps after 5 s with more than 5% of frames late and no
      actuator left.
    - Return to 60 fps only after 10 s at 30 fps, with main-thread p95 at
      11 ms or less and no fence lag ⚑.
  - **Within a mode, move one actuator at a time.** Let it settle for 2 s.
    Keep the move only if the target signal improved (probation).
  - **Actuator order:**
    1. plume samples (GPU; F-35B);
    2. cockpit-screen rate;
    3. map detail;
    4. render scale;
    5. the 30 fps offer.
  - **Thermal decline.** When the reference kernel slows by more than 15%
    over a minute, raise the bar for returning to 60 fps.
- **Gain.** It holds the frame budget in varying scenes. That is worth up to
  the actuators' range, 5–15 ms of GPU [G].
- **Confidence.** Medium.
- **Cost.** M.
- **Exactness.** A quality trade, within the bundle.
- **Cheapest experiment.** The simulator in option 4, before any phone run.
- **Kill result.** In replay it switches mode more than once a minute, or it
  cannot settle within 10 s.

#### 4. Offline tests on recorded traces (flight app)

- **What.**
  - **Record on the phone, every frame:**
    - the interval and busy time;
    - the sections and fence lag;
    - the kernel's time;
    - the actuators' states and the probes' responses.
  - **Fit a plant for each signal.** For example:
    - busy = f(map detail, …) + a residual;
    - GPU = g(scale, detail, plume) × heat(t).
  - **Replay the governor** in a simulator, with the recorded residuals and
    thermal drift. It passes if:
    - it switches mode at most once a minute;
    - it settles within 10 s after a step;
    - it never breaks dwell;
    - it never moves an actuator outside the bundle.
  - **Inject faults.** A 5 ms burst, such as a burst of tiles, must not
    trigger the 30 fps offer.
- **Gain.** None in ms. It makes the governor testable without a phone.
- **Confidence.** Medium. The plant model is only as good as the traces.
- **Cost.** M.
- **Exactness.** Not applicable.
- **Cheapest experiment.** Replay today's automatic detail on one recorded
  trace.
- **Kill result.** The simulator cannot reproduce the recorded behaviour of
  today's automatic detail.

## 7. H6: threads, cores and two code bases

### Ranked options

#### 1. Fewer workers: 2 decoders and at most 4–5 workers in all (engine, F5)

- **Today.**
  - An 8-thread phone gets 7 decoders, by
    `map.loader.decodeWorkers = threads − 1`
    (`foss-earth/app/src/app/browserPolicy.ts:22–30`), and up to 17 workers
    in all.
  - They compete with the main thread, the GPU process, the compositor and
    audio for 4 fast cores.
  - `set.map.loader.decodeWorkers=2` tries F5 with no code.
- **Gain.** −1 to −4 ms of main-thread section time while streaming, if there
  is contention [G].
- **Confidence.** Low until the decoder A/B has run.
- **Cost.** S.
- **Exactness.** Tile arrival timing only: visibly equivalent. Behind a
  setting.
- **Cheapest experiment.** Decoders 7 against 2 in session 1. Measure the
  main-thread section times, and Perfetto's runnable time for the main
  thread.
- **Kill result.** Both:
  - section times differ by under 5%;
  - the main thread is runnable but not running for under 0.5 ms a frame.

#### 2. Workers that yield to the frame (engine)

- **What.**
  - A "frame pressure" word in a `SharedArrayBuffer`. The main thread sets it
    at the start of a frame and clears it when the frame's work ends.
  - Workers check it between tiles, and wait with `Atomics.wait` and a
    timeout while it is set.
  - This is the "adaptive CPU scheduling" proposal in a form that needs no
    core affinity.
- **Gain.** −0.5 to −2 ms [G].
- **Confidence.** Low.
- **Cost.** M.
- **Exactness.** Timing only.
- **Cheapest experiment.** Option 1's arms, with 4 decoders yielding against
  4 not yielding.
- **Kill result.** Under 0.5 ms between those arms.

#### 3. Detecting contention

- **Measurements:**
  - the decoder-count A/B;
  - the reference kernel's slowdown while streaming;
  - Perfetto's scheduling view: runnable time, and which core each thread
    ran on.
- **Memory.**
  - Each worker holds its own WebAssembly heap.
  - On a 4 GB Pixel 2 or S8, 17 workers beside a 307.5 MiB atlas and 562 MiB
    of GPU memory may cost the tab ⚑.
  - Log the memory of the renderer and the GPU process: `dumpsys meminfo`.
- **Gain.** None in ms. It decides options 1 and 2.
- **Confidence.** High on the Pixel 2 (Android 11). Android 9 and 10 include
  Perfetto, but its service may first need
  `adb shell setprop persist.traced.enable 1` ⚑.
- **Cost.** S.
- **Exactness.** Not applicable.
- **Cheapest experiment.** One Perfetto trace in session 1.
- **Kill result.** Perfetto cannot record scheduling on the phone. Then use
  the kernel and the A/B alone.

#### 4. The split between the two owners

- **The flight app alone:**
  - the session kit, the kernels and the M5's phone-path arm;
  - its own settings: the anchor, half-rate physics, the plume, the optics,
    the cockpit-screen rate, the attitude indicator and the HUD;
  - fork.22;
  - the tolerance and motion tests, and the governor's simulator;
  - the ceiling arm for A (`world-shift` is in the flight app's
    `ground-contact`);
  - every arm that existing engine settings allow through the URL.
- **The engine, by prompt:**
  - counters: draws, triangles, GL calls and uploads;
  - a log of jobs a frame, and the selector's decision-change log;
  - `renderer.uniformBuffers`;
  - the cadence settings, and resumable terrain selection;
  - one terrain material, with its culling;
  - incremental or worker selection;
  - a setting that uses `useHighPrecisionMatrix` in place of
    `useLargeWorldRendering`;
  - F5;
  - the governor's supervisor and the half-rate scheduler.
- **How to keep either owner from blocking the other.**
  - Send the engine small prompts it can test, each with a phone result
    attached.
  - Do not wait on its large items.
  - Ask first for settings and counters, which unblock the flight app's
    experiments.
- **Gain, confidence, cost, exactness, experiment and kill result:** not
  applicable. This is a way of working.

## 8. A plan for the next six weeks

The Pixel 2 arrives in week 1. Each week lists what the flight app can do
alone, what the engine must do, and the gate that decides the next step.

### Week 1: measure

- **Flight app, alone:**
  - ship fork.22 when the owner says yes;
  - the session kit, and kernels 3, 4, 7, 2 and 1;
  - the M5's phone-path arm, with upload counts;
  - 0.3's per-frame series at 4× and 6×;
  - three debug switches:
    - `world-shift` frozen, for A's ceiling;
    - draws made no-ops;
    - a busy-wait on the main thread;
  - the tolerance test's two anchors.
- **Engine, with prompts sent on day 1:**
  - counters in the frame-budget snapshot: draws, triangles, GL calls, and
    `bufferSubData` calls and bytes;
  - a log of which 100 ms jobs ran in each frame;
  - the selector's decision-change log;
  - `renderer.uniformBuffers` (auto, on or off);
  - a setting that creates the engines with `useHighPrecisionMatrix` in place
    of `useLargeWorldRendering`;
  - the stagger, and one map budget a frame, as settings.
- **Phone.** Session 1, then the 20-minute soak.
- **Gate.** Session 1 must answer five questions:
  - GPU- or CPU-bound?
  - What does a draw cost on each path?
  - What share of p95 do the 100 ms jobs cause?
  - How much time lies outside the sections?
  - How far off was the projection?

### Week 2: the cheap, exact changes

- **If the phone is GPU-bound** (a GPU frame over 25 ms at 0.68 MP):
  - a render scale for the phone profile;
  - a trial of 32 tile segments;
  - P-113 on the Adreno. It was waiting for a GPU without hidden-surface
    removal;
  - the plume's exact steps.
- **If it is CPU-bound:**
  - the winner of the uniform path;
  - the cadence settings, on the phone;
  - resumable terrain selection (engine);
  - the time outside the sections:
    - DOM containment;
    - the canvas size from a `ResizeObserver` (F4);
    - allocations.
- **Either way, the flight app:**
  - plume rejection and prompt 07's step 1;
  - HUD step 3 (prompt 03);
  - the tolerance test's first version (L25).
- **Gate.** If session 1's mean was over 45 ms, as the projection expects,
  start L10's design and D's reliability probe now.

### Weeks 3–4: the structural changes

- **Engine:**
  - option 3: one terrain material, with culling;
  - option 4: incremental or worker selection, chosen by the log;
  - F5.
- **Flight app:**
  - half rate, with two steps a frame (prompt 12) and timestamped inputs;
  - the governor's logging;
  - the motion test;
  - the optics cadence;
  - A's anchor, but only if its ceiling clears 3 ms.
- **Phone.** Session 2 at the end of week 4. Re-measure everything, and check
  the projections.
- **Owner.** The first phone-profile package (H3, option 3).
- **Gate.** The C172 holds an even 30 fps for 5 minutes on the Pixel 2 with
  the package.

### Weeks 5–6: control, and the decision

- **Engine:**
  - the governor's supervisor and the half-rate scheduler (F4);
  - A's engine half, if A survived;
  - an L10 design note, with a phone prototype of one shared grid.
- **Flight app:**
  - the governor's simulator;
  - for the F-35B, behind settings:
    - the half-resolution plume;
    - Rust optics;
    - run-time batching;
  - acceptance soaks on both phones.
- **Owner decides:**
  - the tiers;
  - the phone profile;
  - whether to start L10 and D.

## 9. Ideas not listed

### From engines that ship on Android

These come from memory, not from sources checked this week.

- **Coarser error toward the horizon.**
  - What CesiumJS does:
    - it raises the screen-space error for distant terrain under fog
      (`Fog.screenSpaceErrorFactor`);
    - it lowers detail toward the horizon for 3D Tiles
      (`dynamicScreenSpaceError`);
    - it loads the screen's centre first (`foveatedScreenSpaceError`).
  - Grazing tiles are the densest geometry (0.4), and a large share of
    selection.
  - A quality trade, so it goes behind a setting.
- **A shared grid with heights in textures.**
  - What MapLibre GL and Mapbox GL do:
    - they draw terrain with one shared grid and a DEM texture sampled in the
      vertex shader;
    - they render map layers into textures for each terrain tile once, not
      every frame.
  - That is L10's design shipping on phones. So L10 is the long-term route,
    not a research item.
- **Constants kept on the GPU.**
  - Unity's SRP Batcher keeps per-object data in persistent GPU buffers and
    uploads only what changed. Frame and material data are shared.
  - H2's options 1b and 3 apply that idea within Babylon's hooks.
- **Native frame pacing.**
  - Android's Frame Pacing library (Swappy) exists because games hit uneven
    30 fps on 60 Hz panels.
  - A page has no control of the swap interval. So the half-rate scheduler
    must do the same with requestAnimationFrame and a tolerance. Measure how
    well it does on the phone.
- **Governors that know about heat.**
  - Unity's Adaptive Performance reads the device's thermal headroom.
  - Chrome gives pages no thermal signal on Android ⚑. As far as I know, the
    Compute Pressure API is desktop-only ⚑.
  - So use the reference kernel as a proxy.

### Our own

- **Triangle density as a phone setting.**
  - `map.terrain.tileSegments` already exists: 8–256, default 64
    (`foss-earth/engine/src/settings/catalogue/loading.ts:430`).
  - 32 segments quarter the triangles.
  - A quality trade. Test it in session 1.
- **An opaque canvas** (`alpha: false`).
  - The engine options set no `alpha`
    (`foss-earth/renderer/src/babylon/createRendererMode.ts:64–68`), and
    Babylon passes them straight to `getContext`. So WebGL's default,
    `alpha: true`, applies [K].
  - The compositor then has to blend the canvas. The saving on Android is
    unmeasured ⚑.
  - Check first that nothing relies on a transparent canvas.
- **The attitude indicator's second WebGL2 context.** It may cost a context
  switch in the GPU process every frame, plus its own compositor layer ⚑.
  Compare it against Canvas 2D on the phone in session 1.
- **CSS containment.**
  - `contain: strict` on HUD panels and overlays limits the scope of style
    and layout.
  - Measure it together with the `ResizeObserver` change. An observer removes
    the forced layout, but not the layout itself.
- **Shader compile hitches.**
  - A new combination of plugin defines compiles a new program. On Adreno
    5xx drivers that can take tens to hundreds of milliseconds ⚑.
  - Compile the known variants while loading, and count compiles a minute in
    flight.
  - The 5-minute warm-up hides these hitches, but users see them.
- **Where `gl.flush()` lands.**
  - The texture-transfer paths flush after uploads
    (`foss-earth/renderer/src/babylon/textureTransfers.ts:127`,
    `foss-earth/renderer/src/babylon/imageTextureUploadWebGl.ts:307`).
  - If that happens between draws of a pass, a tiler may have to store and
    reload its tiles ⚑.
  - Check where in the frame it happens.
- **Memory.**
  - 562 MiB of GPU memory by macOS's count, with a 307.5 MiB atlas allocated
    whole at start, on a 4 GB phone.
  - Chrome's GPU memory limits on Android ⚑ may evict textures or lose the
    context.
  - Measure on the phone. The growing atlas (L22) matters more on phones than
    its audit row suggests.
- **Horizon and occlusion culling of tiles.**
  - At low altitude among mountains, count how many of the 220 tiles are
    hidden behind terrain or below the horizon.
  - ⚑ I did not check what the selector already does.
- **F4's asynchronous lens-flare readback can wait.** The flare is off by
  default (`foss-earth/sky/src/settings.ts:674–681`).
- **Keep `getError` out of the frame.**
  - It was reported slow in Chrome 142 on Android.
  - Today the attitude indicator calls it only at setup
    (`fly/src/flight/hud/attitudeWebGl2.ts:155`).
- **Pointers to ideas elsewhere in this review:**
  - timestamped inputs (H5, option 1);
  - the slack probe (H1);
  - the reference kernel (H5, option 2);
  - V8-exact Rust math (H3, option 4);
  - exact plume rejection (H4, option 1);
  - R ≤ 1 km for A (0.8).

## 10. The three places where you are most likely wrong

1. **"The phone is limited by its main thread."**
   - Two things are unmeasured:
     - the GPU: 15× slower, 1.8 M triangles in under 1 MP, and virtual
       texturing with `textureGrad`;
     - Chrome's GPU process, which runs synchronous GL calls through the
       passthrough decoder on the same four fast cores.
   - The plan has no track for either, and every H2 option is a main-thread
     option.
   - If session 1 shows a GPU frame over 25 ms, the order changes completely.
2. **"The desktop profile ranks the options."**
   - Four things undermine it:
     - the desktop ran a different uniform path;
     - 4.2 probably ran WebGPU;
     - the means hide the 100 ms jobs that set p95;
     - a quarter of the main thread lies outside the sections.
   - So the evidence for putting A at step 3 is weak.
   - The exact, engine-only changes are likely to give more for each week of
     work: the uniform path, the cadence, and one terrain material.
3. **"A changes rounding below a millimetre, and a sticky Babylon offset is
   enough."**
   - A sticky offset still uploads every mesh UBO on WebGL2, because the
     override marks the matrix updated.
   - Only removing the override stops the uploads. That brings float32
     rounding of 0.2–0.8 px onto cockpit edges at R = 4 km.
   - The sun, the moon and the lamps would still dirty every tile's material.
   - So A's gain on the phone may be small, and its cost is the flight app's
     largest refactor.

## Sources

**Babylon's UBO exceptions:**

- Why UBOs are off on Mac Chrome (slow loading of large models):
  <https://forum.babylonjs.com/t/ubo-support-is-false-on-chrome-with-m1-mac/35503>
- The Chromium issue behind it (`getUniformBlockIndex`):
  <https://forum.babylonjs.com/t/engine-disableuniformbuffers-is-set-to-false-in-mobile-mode-and-cause-a-bad-performance/41228>
- Why UBOs are off on Chrome 120–129 Mobile (missing meshes):
  <https://forum.babylonjs.com/t/problems-on-chrome-mobile-since-december-7th-2023/46288>

**Chrome:**

- Chrome 138 is the last version for Android 8 and 9:
  <https://groups.google.com/a/chromium.org/g/chromium-dev/c/vEZz0721rUY>
- The passthrough command decoder on Android:
  <https://chromium.googlesource.com/chromium/src/+/46f646e60d124dce28b3896a1ee00bd54d3dbd8d>
- `getError` slow in Chrome 142 on Android:
  <https://groups.google.com/g/webgl-dev-list/c/c5DiHysEEOw>
- Fence status and the event loop:
  <https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/clientWaitSync>

**GPU benchmarks** (GFXBench Aztec Ruins):

- <https://www.notebookcheck.net/Adreno-540-vs-Adreno-610-vs-Adreno-612_7714_9921_9876.247598.0.html>
- <https://www.notebookcheck.net/Adreno-540-vs-Adreno-640-vs-Adreno-630_7714_9446_8780.247598.0.html>
- <https://www.notebookcheck.net/Apple-M5-GPU-Benchmarks-and-Specs.1139076.0.html>

**Tools and guidance:**

- Qualcomm's shader best practices (UBO size):
  <https://developer.qualcomm.com/sites/default/files/docs/adreno-gpu/snapdragon-game-toolkit/gdg/gpu/best_practices_shaders.html>
- Android GPU Inspector's counters:
  <https://developer.android.com/agi/sys-trace/counters>

**Not found.**

- Published frame rates for WebGL map or game engines on Adreno 5xx.
- Speedometer 3 or JetStream 2 results for the SD835. So the ×10 CPU factor
  for browser JavaScript is still unverified.
- Android- or Adreno-specific evidence on WebGL2 in workers.
