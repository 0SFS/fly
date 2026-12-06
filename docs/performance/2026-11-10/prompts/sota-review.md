# Review prompt: 60 fps on Snapdragon 835 phones for a browser flight simulator

Today is 10 November 2026. You cannot see the code, so everything you need
is in this prompt. Measured numbers give their date and machine. Estimates
are labelled as estimates.

## Your role

You are reviewing the performance plan of a browser flight simulator that
runs on a streaming 3D globe. Review it as a principal engineer with
experience in:

- WebGL2 on Android and Adreno GPUs;
- Babylon.js internals;
- streaming terrain: quadtree selection, virtual texturing and CDLOD;
- WebAssembly and workers;
- frame pacing and its control loops.

The team has used up the easy wins. Each large gain that remains has at
least one of these problems:

- it changes the architecture;
- it changes the output slightly;
- it spans two code bases;
- it cannot be judged without a phone, and no phone has been profiled.

I want your judgement on these planning questions, not general advice. Be
specific and sceptical. Keep what you know, what you infer and what you guess
apart. If our numbers or reasoning are wrong, say so first.

## The question in one paragraph

The target is 60 frames per second on 2017 Snapdragon 835 phones in Chrome
on Android, which gives WebGL2 only. We have only desktop measurements. Scaled
by an estimated ×10 CPU factor, they put today's C172 flight over streaming
terrain at about 17–25 fps on such a phone, limited by the main thread.

- 60 fps needs about a 3.5–5× cut in main-thread work per frame.
- An even 30 fps needs about 1.5–2×.

Three blocks of similar size share the main thread: Babylon's draw
submission, the map's tile selection, and the flight itself. No single fix is
enough. Which architectural moves, in which order, and after which
measurements, give the best chance of reaching the target within the
project's rules?

## 1. The product

- **Aircraft.** A browser flight simulator, served as a static site, with
  three aircraft: Cessna 172, Cirrus SF50 Vision Jet and F-35B (short takeoff
  and vertical landing).
- **Flight dynamics.** JSBSim, a C++ flight-dynamics library, compiled to
  WebAssembly with Emscripten and embind.
  - It is the project's JSBSim fork, SDK 1.2.4-fork.21, which still uses
    JavaScript exception trampolines.
  - Physics runs at a fixed 60 Hz on the main thread, with each frame's steps
    batched.
  - The F-35B adds a detailed F135 engine plant: Newton solves on a gas path.
- **Rendering.** Babylon.js 8.56.2, with one canvas and one scene. It uses
  WebGPU where available and WebGL2 otherwise.
  - Frames are drawn on demand. During flight a hold keeps them coming.
  - A frame cap, 60 by default, skips presentation when frames would come too
    soon.
- **The globe.** A separate project draws it.
  - Raster terrain comes from public elevation tiles: Terrarium-encoded PNG
    with 512² samples a tile, built into 65 × 65-vertex meshes.
  - Imagery comes from 256-pixel JPEG tiles. Google Photorealistic 3D Tiles
    are optional and need a key.
  - Imagery is sampled through a virtual-texture atlas: a page table, a
    mipmapped RGBA8 atlas and `textureGrad`.
  - Each terrain tile is its own mesh, with its own `StandardMaterial` and
    three material plugins.
- **On the main thread, in TypeScript:**
  - terrain and imagery selection, as time-budgeted quadtree traversals that
    measure each tile's projected footprint over sampled terrain heights;
  - imagery binding, residency and distribution, and a "loaded detail"
    readout;
  - Babylon's frame and the DOM (HUD overlays and panels);
  - the flight: physics steps, cameras, HUD, instruments, the aircraft rig,
    audio, and the F-35B's exhaust optics.
- **In workers, Rust/WebAssembly cores** (SIMD, LTO):
  - elevation decode, terrain mesh building and heights;
  - the sky, a 32 × 32 vertex-colour dome ray-marched on the CPU;
  - Google tile preparation and a ground BVH.

  The page is cross-origin isolated (a service worker adds the headers), so
  decoded heights are shared through `SharedArrayBuffer`. By default an
  8-thread phone gets 7 decode workers and a budget of up to 17 workers.
- **F-35B extras:**
  - A nozzle rig: 7 flap roles × 16 segments, now drawn as instances.
  - An exhaust plume, ray-marched through a box proxy. It takes 32 samples a
    pixel, has a depth pre-pass of nearby meshes for occlusion, and writes
    fragment depth.
  - A CPU "optics" field, 64 axial × 32 radial samples, evaluated in
    TypeScript on every frame the plume shows.

## 2. Target, devices and budget

- **Devices.** Galaxy S8, Pixel 2 and OnePlus 5.
  - Snapdragon 835: 4 fast Kryo 280 cores up to 2.45 GHz, 4 slow cores, and
    an Adreno 540 GPU.
  - 4–8 GB of RAM, Android 9–11, Chrome.
  - WebGPU on Android needs Android 12 or later, so these phones have WebGL2
    only.
- **Pixels.** The current defaults cap the canvas at 1.5 device pixels per
  CSS pixel, with no MSAA.
  - A Pixel 2's full screen, 411 × 731 CSS pixels at 2.625, becomes about
    617 × 1097 = 0.68 MP.
  - Our test viewport, 412 × 915 at 2.625, becomes 618 × 1372 = 0.85 MP.
- **Budget.** 12 ms of main thread and 12 ms of GPU per frame, at p95 and
  p99, sustained after a 5-minute warm-up.
- **Development machine.** An Apple M5 laptop, fanless, with Chrome. Every
  ratio below is an estimate:
  - **CPU.** M5 to SD835 is about ×10 single-thread (Geekbench 6: about 4,200
    against 400–430).
  - **Throttling.** Chrome's 4× CPU throttle on the M5 is roughly a phone
    2.5× faster than an SD835.
  - **GPU.** The Adreno 540 is about 7–8× slower than the M5's GPU.
- **No GPU time on Android.** `EXT_disjoint_timer_query_webgl2` is on about
  0.2–0.4% of Android devices (web3dsurvey), so the page gets no GPU time
  there.
- **No phone has been profiled.** Every phone number below is an
  extrapolation.

## 3. Rules the plan must respect

- **Exactness.** A speedup becomes the default only if every output bit
  stays the same.
  - The proof is a differential test against the old code, plus a
    deliberately broken version (a mutant) that the test must catch.
  - Golden digests are never updated to make a change pass.
- **Changes that alter output** (pixels, tile choices, numerics) go behind a
  setting whose default is today's behaviour.
  - The project owner tries them through URL parameters
    (`?set.<key>=<value>`) and decides.
  - On 8 November the owner accepted a bundle of phone-friendly defaults this
    way (P-157).
  - The globe's own audit concludes that "the exact track is spent": its
    measured targets are within 2–4% of their same-behaviour floors.
- **No asset changes.** Aircraft models are not changed for speed. Merging
  the F-35B's static parts was ruled out.
- **No Babylon.js patches.** Use its options and hooks.
- **No silent downgrade.** Never switch a user to a lower-quality mode
  without asking. Offer it, and remember a decline.
- **Physics.**
  - Steps stay fixed.
  - Time accounting stays closed: received = simulated + discarded + pending
    + warped seconds.
  - A physics worker was tried and rejected (section 6).
- **Measurement.**
  - Arms are interleaved, with an A/A control.
  - A machine-wide lock keeps two agents from timing at once.
  - Runs are short, because the laptop is fanless.
- **Two code bases.** One is the flight app (several packages). The other is
  the globe engine, which an autonomous agent maintains. When the flight app
  needs engine work, it sends a written prompt instead of editing the engine.

## 4. Measurements

### 4.1 Desktop: where a C172 frame goes

These runs are from 9 November: M5, Chrome, WebGL2, 1280 × 720 at one device
pixel per CSS pixel. The C172 flew over streaming default terrain with about
220 visible and 336 active tiles, at 60 fps, which is the display's limit.
The table gives main-thread milliseconds per frame from the in-app frame
profiler, two passes.

| Section | ms per frame | Notes |
| --- | --- | --- |
| All instrumented sections | 4.67–4.71 | |
| `render`: Babylon's `scene.render` | 1.88–1.94 | Draw about 0.95; active-mesh evaluation about 0.55 |
| `flight` | 1.55–1.60 | |
| `flight/view` | 0.85–0.90 mean; p95 3.4–3.7 | Mostly the second map update (5c), plus the floating origin, chase camera and aircraft rig |
| `flight/physics` | 0.23 | JSBSim steps |
| `flight/hud` | 0.22 | |
| `map`: the globe's frame preparation, with the first map update | About 1.1; p95 3.8–4.3 | |
| `sky` | 0.06 | |
| GPU, globe pass (WebGL2 timer spans) | 1.9–2.7 | The spans include other contexts' work, so this is an upper bound |

- **Work outside the sections.** The profiler's sections leave out garbage
  collection, worker messages, style and layout, and the compositor commit.
  Today's phone-viewport run (4.2) saw 348 ms/s of main-thread tasks against
  4.28 ms per frame in sections at 60 fps. That leaves about 1.5 ms per frame
  outside them.
- **Map work since 7 November.** A map change that stopped recreating 98% of
  tiles in flight (P-126) is in these numbers. It saved about 70 ms/s of main
  thread at 1×.

### 4.2 Desktop at a phone's viewport, with CPU throttling

A globe-engine report of 7 November measured the C172 in flight at a phone's
viewport, 412 × 915 at 2.625, by day. The report does not state the backend;
the M5's default is WebGPU. Figures are ms/s of main thread, including
callees.

| CPU throttle | fps | Main thread busy | Frames over 25 ms | Map updates (both) | Imagery selection | Terrain selection | Loaded-detail readout | Canvas size read with forced layout |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 4× | 55 | 74–80% | 1–2% | 180–190 | 50–54 | 53–56 | 27–31 | 34–38 |
| 6× | 41 | 98% | 28–29% | 257 | 74–75 | 76–80 | 42–43 | 43–44 |

The 4× row leaves out one outlier run of six: 50 fps, 96% busy and 11% of
frames over 25 ms.

One partial run is from 10 November: the same viewport, canvas 618 × 1372,
C172, no throttle, WebGL2. It gave 60.0 fps, p95 16.7 ms, 4.28 ms per frame in
sections and 348 ms/s of tasks. It used 4 s of settling and an 8 s window.
The run was stopped before its throttled arms.

### 4.3 The F-35B on the desktop

These runs are from 21 October: M5, WebGL2, 1280 × 800, a settled scene with
no streaming, and physics at 120 Hz at the time. The figures come after that
month's fixes.

- **Frame work: 3.85 ms**, down from 7.70.
  - Flight tick 1.59 ms: view 0.57, physics 0.43, HUD 0.42.
  - Render 2.21 ms, down from 5.12: draws 0.68 (from 3.53), render targets
    0.46, active meshes 0.21.
  - The C172's render was 0.36 ms.
- **Scene meshes:** 281 for the F-35B and 31 for the C172, before the nozzle
  flaps were instanced (112 draws became 7).
- **GPU on the M5:** C172 0.55 ms, F-35B 3.05 ms, at 1280 × 800.
- **Exhaust CPU:** 33–55 ms/s of main thread on the M5, in October's notes:
  gas optics 11–19, field geometry 4–6, and choosing the depth pass's
  candidate meshes 18–30. A later exact change made the optics evaluator
  15–22% faster.
- **What is left.** The October summary: "The remaining profile is dominated
  by ordinary matrix, draw/uniform and viewport work."

### 4.4 Phone estimates and our arithmetic

The 5 November audit estimated an SD835's main thread per frame by scaling
desktop runs ×10. These figures come from before several later fixes:

| Scenario | Flight tick | Babylon render | Map | Total |
| --- | --- | --- | --- | --- |
| C172, settled | 7.7 | 3.6 | — | 11.3 ms |
| F-35B, settled | 15.9 | 22.1 | — | 38 ms |
| C172, streaming | 4.2 | 9.8 | 27.5 | 41.5 ms |

Its GPU estimates were about 10 ms for the C172 and over 30 ms for the F-35B,
at full device resolution, before the 1.5 cap.

Our arithmetic today:

- **Where the C172 is.** It takes 4.3–4.7 ms per frame in sections at M5 1×,
  and about 5.8 ms with everything. At ×10 that is 43–58 ms on an SD835:
  17–23 fps if all of it scaled.
- **The 6× point agrees.** 41 fps at 98% busy is about 24 ms per frame. At
  ×10 that is about 40 ms, or 25 fps.
- **What 60 fps needs.** At most 12 ms on the phone, which is at most 1.2 ms
  of today's M5 work per frame: a 3.5–5× cut.
- **What an even 30 fps needs.** About 28 ms, leaving room for vsync jitter:
  a 1.5–2× cut.
- **Why ×10 may mislead, in both directions:**
  - **Selection is time-budgeted:** 2 ms per update, and the flight runs two
    updates a frame. A slower CPU does not take 10× longer. It covers fewer
    tree nodes per frame and detail arrives later, which makes the phone's
    frame look better and hides a quality cost. It also means imagery
    selection alone can take about 4 ms of a 12 ms phone frame while the view
    moves, because on a slow CPU the traversal rarely finishes inside its
    budget.
  - **Drivers.** Per-draw and per-uniform-upload costs in Android GL drivers
    may scale far worse than ×10.
  - **What throttling leaves out:** Chrome's GPU process, memory bandwidth,
    the big.LITTLE scheduler and thermal clocks.

## 5. Why the main thread is busy: the structural causes

### 5a. The world moves under the camera every frame

- **The flight app's floating origin.** To keep single-precision numbers
  small, the flight app keeps the aircraft at the scene's origin.
  - The globe's world root, which holds all streamed map content, hangs under
    a `world-shift` node (`ground-contact/src/floatingOrigin.ts`).
  - Every frame, that node takes the rotation and translation of the
    aircraft's local east–up–south frame.
  - So in flight every enabled map mesh's world matrix changes every frame.
    Babylon recomputes it and the mesh's bounding box, and every drawn mesh
    uploads its uniforms.
- **Babylon's floating origin as well.** The renderer creates both engines
  with `useLargeWorldRendering: true`, which gives 64-bit CPU matrices and
  Babylon's floating origin.
  - As Babylon binds each mesh, it subtracts the eye from the mesh's world
    matrix and compares each uniform's name against strings.
  - It then marks the buffer updated (`OffsetWorldToRef` calls
    `markAsUpdated`), so the uniform buffer's cache never hits.
  - So every drawn mesh, on every moving frame, pays four things:
    - a 16-value copy and subtraction;
    - 16 `Math.fround` comparisons;
    - a whole-buffer comparison;
    - a `writeBuffer` or `bufferSubData`.
  - For the flight app this second floating origin is redundant: the eye is
    always within tens of metres of the origin.
- **The engine's L3 proposal covers only Babylon's offset.** It would rebase
  Babylon's origin only when the eye is more than R = 4 km from it; at 4 km a
  float32 has steps of 2⁻¹² m.
  - Without the offset, a still mesh would skip the per-mesh upload, because
    `UniformBuffer.update` returns early when nothing changed.
  - For the flight app, the first layer needs its own fix as well: a fixed
    east–up–south anchor that the aircraft and cameras move within, rebased
    when the aircraft is more than R from it.
  - Many flight-app consumers assume the aircraft is at the origin: cameras,
    compass, attitude views, exhaust, trails, audio, debug overlays and the
    drone mode.
- **Its share is unmeasured.** No one has measured how much of the render
  time this explains. The first measurement is to count `writeBuffer` calls
  per frame with and without a sticky origin.
- **Render bundles would need WebGPU.** WebGPU render bundles (Babylon's
  snapshot rendering) can replay a static frame's draws. The target phones
  have WebGL2 only. There, static uniforms save the matrix work and the
  uploads but not the per-draw calls.

### 5b. One mesh, one material and one draw per tile

- **Materials.** Terrain tiles each have a `StandardMaterial` with three
  plugins. Google tiles each have an unlit PBR material.
- **Draw order.** Babylon's opaque order sorts by material, not depth.
- **Candidates.** Babylon's per-frame walk already skips disabled meshes
  (P-110).
- **Draw count.** Draws per frame have not been counted. From tile and mesh
  counts, a C172 streaming flight has a few hundred (estimate).

### 5c. Map selection on the CPU, twice a frame in flight

- **Imagery selection.** The selector is a budgeted quadtree traversal, 2 ms
  per update. While the view moves, it restarts at most every 100 ms.
  - It measures each node's projected footprint over a 65 × 65 height
    lattice.
  - The loaded-detail readout and the distribution step measure the view
    again. The readout now runs at the selector's 100 ms cadence (P-074).
- **Two updates per frame.** The flight calls the map's update twice a
  frame: once in the engine's frame preparation, and once when it sets the
  camera state.
  - On 7 November, removing one (P-072) gave no gain: the remaining update
    absorbed the work.
- **Costs measured on 22 October,** in flight at 1×, before later fixes, as
  self time in ms/s:

  | Selector | Binding | Imagery runtime | Residency |
  | --- | --- | --- | --- |
  | 53 | 28 | 18 | 9.6 |

### 5d. A forced layout at the start of each frame

- **The cause.** Each frame begins by reading the canvas's CSS size, which
  forces style and layout whenever the DOM has changed.
- **The cost.** 15.6–16.2 ms/s at 1× on 22 October, and 34–38 ms/s at 4× at
  the phone viewport.
- **The fix tried.** Caching the size was rejected once, because a resize
  would show one frame late.
- **The fix proposed.** A size taken from a `ResizeObserver`, behind a
  setting (F4, step 4).

### 5e. The flight's own work

- **JSBSim.** About 0.23 ms per frame for the C172 at M5 1×. A faster build
  is ready (section 6).
- **HUD.** About 0.2 ms, after recent exact work.
- **F-35B.**
  - Render CPU is 2.2 ms, against 0.36 for the C172.
  - Exhaust CPU (optics, field geometry and depth candidates): 33–55 ms/s
    before the 15–22% cut to the optics, about 5–9 ms per frame on an SD835
    (estimate).

### 5f. Workers compete for the four fast cores

- **How many.** By default an 8-thread phone runs 7 decoders and up to 17
  workers in all.
- **What they compete with.** The main thread, Chrome's GPU process and
  audio, all on the four fast cores.

## 6. Plan status

**Done.** These are exact unless marked.

| Item | What it did |
| --- | --- |
| P-157 (owner-accepted output changes) | Phone defaults. Canvas at most 1.5 device pixels per CSS pixel; no MSAA; 60 fps cap. Dynamic resolution on, but inert without GPU timers. Google tile error 32 px. Automatic terrain and imagery coarsening from frame intervals. Instanced aircraft parts, propeller discs, flat HUD, uniform ground light. An FSR-1-style upscaler stayed off: it drew flat grey below full resolution |
| P-110 | Hidden map meshes are no longer offered to Babylon |
| P-074 | The loaded-detail readout runs at the selector's cadence |
| P-071 | A still activity outline replaced the spinning one |
| P-126 | A moved terrain region no longer recreates its tiles. About −70 ms/s at 1×. It is in the engine's main branch; the ledger still lists it as adopt or revert |
| HUD | Diff writes, batched observations and scene reuse |
| Attitude indicator | Drawn with WebGL2, chosen by Auto on WebGL2 globes |
| P-139 | Nozzle flaps instanced: 112 draws became 7 |
| Smaller fixes | The ground-light probe array, depth-pass matrices, a control-surface batch, and spatial sampling in the exhaust evaluator (−15–22%) |

**Ready, waiting only for the owner's yes:** JSBSim fork.22. It adds
WebAssembly exceptions and the F135 plant's repeat and nozzle memos, and it
is bit-identical.

- In Node on the M5, an F-35B step went from 87.6 to 39.7 µs, and a C172 step
  from 11.3 to 7.0 µs.
- In Chrome, the exceptions change alone cut the time inside JSBSim from 17.1
  and 16.6 to 13.4 and 14.0 ms/s for the F-35B, and from 7.5 and 8.2 to 5.9
  and 6.4 for the C172 (two interleaved runs each).

**Held: built or measured, waiting on a decision or on a non-Apple GPU:**

| Item | Why it waits |
| --- | --- |
| P-113, opaque meshes drawn near to far | No gain on Apple GPUs, which remove hidden surfaces before shading. With Google tiles it changes 41–61 of 1,024,000 pixels, mostly at exact depth ties; the default map changes 0–5. It needs a GPU without hidden-surface removal, such as an Adreno |
| P-109, Google tile memory accounting and 16-bit indices | Both change pixels |
| The exhaust depth-projection candidate | Validated numerically; its image check is unproven |
| P-078, P-080, P-073 | Nozzle creep, absent properties, imagery verification |

**Rejected after measurement.** Do not propose these again without new
evidence:

| Item | Why it was rejected |
| --- | --- |
| P-054, flight dynamics in a worker | At most 0.64 ms per frame could move. The result shows one frame later. It was 6.4% slower at low altitude, because the main thread must answer each step's terrain queries. Total CPU rises |
| P-072, one map update per frame instead of two | No gain |
| P-134, a sphere pre-test for exhaust depth candidates | No gain |
| P-135, optimistic-inclusion culling | It saved about 4 draws, in the cockpit only |
| P-055: JSBSim rewritten in Rust; worker pools for dependent simulation steps; an exhaust worker chosen from a microbenchmark; polygon reduction alone as a CPU fix | Rejected in the 21 October review |
| Caching the canvas size without an observer | A resize would show one frame late |
| More exact micro-work in the imagery selector | Not recommended, because GPU feedback (L4) would replace that code |
| WebAssembly code caching | The cores are too small to benefit |
| SIMD | Already on |

**Not started.** The flight app's prompts are from the 5 November audit:

| Prompt | What it would do |
| --- | --- |
| 01 | The phone profile |
| 02 | Offer an "older phone" preset (partly covered by P-157) |
| 03, step 3 | Skip sub-pixel attitude redraws |
| 07 | Exhaust on the GPU, in this order: no fragment-depth write while depth occlusion is active; rays clipped to the plume's envelope; samples in proportion to the ray's span; a half-resolution plume with a depth-aware upsample; `mediump` |
| 08 | Exhaust optics in Rust, synchronous first, then in a worker; a field cadence |
| 10 | Wire in the Rust ground-contact kernels |
| 12 | Frame-locked physics steps |
| 13 | Opaque draw order and a cockpit pre-pass |

The globe engine's prompts from the same audit:

| Prompt | What it would do |
| --- | --- |
| F3 | Incremental or worker imagery selection |
| F4 | A governor without GPU timers; even half-rate pacing; asynchronous lens-flare readback; canvas size from a `ResizeObserver` |
| F5 | 2–3 decoders on phones |

The globe engine's larger items (L numbers are IDs, not ranks):

| Item | What it would do |
| --- | --- |
| L3 | A sticky origin |
| L4 | GPU feedback for imagery |
| L10 | One shared terrain grid, with heights in textures (CDLOD) |
| L11 | One request queue, ordered by benefit per byte |
| L13 | GPU texture compression |
| L14 | The sky on the GPU |
| L15 | One worker pool |
| L22 | An imagery atlas that grows as needed |
| L25 | A tolerance test for changes that are not bit-identical |
| C3 | Rendering from an `OffscreenCanvas` in a worker |

In progress in the engine now: an imagery atlas built on a 2D texture array.

## 7. The hard problems

### H0. Is the target right?

60 fps sustained on an SD835 may not be realistic for this workload in a
browser.

- Should the plan aim for an even 30 fps there, and 60 fps from a newer class
  of phone up?
- What tiers and acceptance numbers would you set: p95, p99, and after a
  thermal soak?
- What evidence can you cite, such as WebGL map or game engines on Adreno 5xx
  phones?

### H1. Planning without ground truth

**What we know.**

- No phone has been profiled, and the ×10 factor is a guess.
- Desktop WebGL2 GPU timers measure spans that include other work.
- Android pages get no GPU timer queries.

**Options:**

1. Buy a used SD835 phone and run prompt 01:
   - capture `chrome://gpu`;
   - warm up for 5 minutes, then capture 60 s;
   - record DevTools traces over ADB and the in-app frame-budget snapshot;
   - run the same scenarios again with phone values in the URL.
2. A device farm.
3. A calibration suite run on both the phone and the M5, to give a factor per
   kind of work:
   - JavaScript and WebAssembly kernels;
   - N draws, with and without per-draw uniform-buffer updates;
   - `bufferSubData` against `uniform*` calls;
   - texture upload, fill rate and shader compile time.

**Questions:**

- Which few numbers would change the order of the plan?
- Design the first two-hour phone session: what to measure, in what order,
  and how to tell GPU-bound from CPU-bound without timer queries. Candidates
  include a WebGL2 `fenceSync` completion lag, Perfetto or Android GPU
  Inspector system traces, and the GPU process's trace events.
- How do we project a desktop profile onto the phone kind by kind, and check
  the projection?
- How should the protocol handle thermal throttling?

### H2. The main thread's architecture

**What we know:** sections 4 and 5. The options:

- **A. A still world.** Give the flight app a sticky anchor, and turn
  Babylon's per-frame offset off or make it sticky too. Then freeze world
  matrices and bounding boxes for tiles. Uniforms stop changing between
  rebases.
- **B. Fewer draws.**
  - Share one terrain material, with each tile's parameters in a texture.
  - Draw the terrain as one instanced grid with heights in a texture (L10,
    CDLOD).
  - Batch the Google tiles, or use `WEBGL_multi_draw`.
- **C. Less selection.** Any of:
  - incremental split and merge from the previous cut, bounded by d/(d ± Δ);
  - selection in a worker that reads the shared heights, one frame old;
  - GPU feedback (L4). On WebGL2 that is an extra pass drawing the terrain
    again at 1/8 resolution, plus a pixel-buffer readback with a fence;
  - time budgets set from the frame's measured slack instead of a fixed 2 ms.
- **D. Threads.** Babylon and the map move to a worker with an
  `OffscreenCanvas` (C3).
  - The main thread keeps the DOM, input and JSBSim, and shares aircraft
    state through shared memory.
  - A frame's time then approaches the larger of the two threads instead of
    their sum. Each thread must still fit the budget.
- **E. Babylon options not yet tried:**
  - `freezeActiveMeshes`, refreshed by hand when tiles change;
  - `freezeWorldMatrix` and `doNotSyncBoundingInfo`;
  - skipping Babylon's frustum test for tiles the selector already culled;
  - `disableUniformBuffers` on WebGL, which uses plain uniforms instead of
    uniform-buffer uploads;
  - `performancePriority`.

**Our observations.** Challenge them.

- A is the only option that removes O(meshes) work from every frame without
  changing what is drawn. It is still not bit-identical: rounding changes
  below a millimetre.
- On WebGL2, the extra pass in L4 pays back part of its CPU saving by
  submitting the terrain draws again, unless it runs at a low rate.
- D is the only way to put a second fast core to work on the frame. It is
  also the largest change, and 60 fps would still need A–C.

**Questions:**

- Which combination reaches 12 ms on an SD835, and which reaches 28 ms? Give
  your estimate of each step's gain.
- In what order? A makes render bundles possible on WebGPU, and it makes D's
  worker cheaper.
- Are per-mesh uniform-buffer uploads a known pathology on Adreno 5xx GLES
  drivers, or under ANGLE? Would `disableUniformBuffers`, or fewer and larger
  uniform buffers, win?
- Is WebGL2 on an `OffscreenCanvas` in a worker reliable in Chrome on
  Android 9–11 with an Adreno 540?
- What would you measure first to choose between incremental, worker and
  GPU-feedback selection?

### H3. Admitting changes that are not bit-identical

**What we know.**

- **The rule** is in section 3.
- **The L25 proposal:**
  - fixed, settled views;
  - FLIP, or SSIM, between the shipped build and the candidate;
  - height differences at the vertices for terrain changes;
  - limits set once;
  - results recorded beside the speed figures.
- **What waits on it.** Almost every large item: L1 (coarser elevation), L3,
  L4, L10, L12 (coarse tiles as gap fillers), L13 and L14; prompt 07's steps
  2–4; F3's worker; and prompt 12. The phone pixel defaults (L7) were
  accepted directly, as P-157.

**Questions:**

- Design a tolerance test with these properties:
  - cheap to run;
  - trusted by an owner who is not a graphics specialist;
  - stable across GPUs, whose derivatives differ in their last bits.
- How do we cover motion (flicker, popping, temporal stability) and not only
  still frames?
- How do we present a phone profile as one decision, while each part stays
  revertible on its own?
- Which listed changes could be engineered to be exact after all?

### H4. The F-35B

**What we know.**

- **Render CPU.** 2.2 ms on the M5, against 0.36 for the C172. The F-35B had
  281 scene meshes before the nozzle instancing, and asset changes are ruled
  out.
- **The plume:**
  - 32 samples a ray through a box;
  - the box's empty corners (20–30% of covered pixels) run the full loop;
  - no early exit;
  - fragment depth written for the depth test, which turns off the Adreno's
    low-resolution Z culling;
  - a depth pre-pass of nearby meshes.
- **The exhaust CPU.** 33–55 ms/s: gas optics 11–19, field geometry 4–6 and
  depth candidates 18–30, before the 15–22% cut to the optics. A Rust version
  of the optics must save at least 0.25 ms of main-thread p95 per field on the
  target device, with no loss in p95, p99, input, state age or total CPU.

**Questions:**

- What is the cheapest path to fit the plume into a phone GPU budget at
  0.6–0.85 MP? Order prompt 07's steps, or propose better ones: for example,
  the main depth buffer instead of a pre-pass, or a cheaper analytic plume at
  distance.
- How do we cut the CPU cost of 281 meshes without changing the asset?
  Options include runtime batching by motion group, world matrices frozen
  relative to the aircraft root, and instancing repeated parts.
- For the optics: Rust synchronous, a worker, or a slower cadence with
  blending?

### H5. Governors and pacing without GPU timers

**What we know.**

- **Dynamic resolution** is governed by GPU time, so it never runs on
  Android.
- **The map's automatic detail** coarsens from frame intervals. It aims at
  the measured display interval, and honours the cap.
- **Frame rate.** The cap is 60. There is no half-rate pacing.
- **Physics** runs at a fixed 60 Hz; 30 Hz has not been validated.
- **Step jitter.** With frame jitter, 1.3–5% of frames run 0 or 2 steps.
  Prompt 12 proposes snapping within 1 ms, behind a setting.

**Questions.** Design the control system for a phone:

- **Signals.** Frame intervals, main-thread busy time per frame, Long
  Animation Frame entries, and a WebGL2 fence's completion lag as a GPU-bound
  signal.
- **Attribution.** Main thread against GPU against compositor.
- **Actuators.** Render scale, map detail, plume samples, cockpit-screen
  rate, and 60 or 30 fps.
- **Arbitration.** Keep the loops from fighting, with hysteresis, dwell time
  and thermal decline.
- **Half rate.** When should the system drop to an even 30 fps (every second
  vsync), and how should physics step then? Two 60 Hz steps per frame?
- **Testing.** How do we test it offline on recorded traces?

### H6. Threads, cores and two code bases

**What we know.**

- **Cores.** The phone has 4 fast and 4 slow cores. The browser exposes no
  core affinity.
- **Proposals on the table:**
  - F5: 2–3 decoders on phones;
  - L15: one worker pool;
  - adaptive CPU scheduling.
- **Ownership.** The globe engine has its own owner. The flight app asks for
  engine work through prompts.

**Questions:**

- What worker counts suit an SD835, and how can we tell when workers slow
  the main thread?
- How should the work be split so neither owner blocks the other? Which parts
  of H2 can the flight app do alone?

## 8. Our current lean

Critique it, re-order it or replace it.

1. Ship fork.22 now. It is exact and ready.
2. Before any large build, get an SD835 phone and run a short calibration and
   prompt 01. Include draw-call and uniform-upload microbenchmarks, and try
   `disableUniformBuffers`.
3. In the flight app, behind a setting:
   - give the floating origin a sticky anchor;
   - ask the engine to make Babylon's floating origin optional or sticky;
   - measure uniform writes and render time per frame.
4. In the engine (prompt F4):
   - the governor without timers, and even half-rate pacing;
   - the canvas size from a `ResizeObserver`;
   - F5's phone worker budget.
5. For the F-35B:
   - prompt 07, step 1: no fragment-depth write while depth occlusion is
     active;
   - then the envelope clip;
   - an optics cadence.
6. For the map:
   - incremental selection (exact) first;
   - a worker selector as the WebGL2 route;
   - GPU feedback (L4) for WebGPU later.
7. Build the tolerance test (L25), then put one phone-profile decision to the
   owner for all the output-changing items.
8. Later, render in a worker (C3), once A–C make a frame small enough for
   one worker core.

## 9. Reference facts

**Kinds of ID:**

| ID | What it is |
| --- | --- |
| P-nnn | A row in the shared performance ledger |
| Ln | An item in the globe engine's limits audit |
| 01–13 | The flight app's prompts from the 5 November phone audit |
| F1–F5 | The globe engine's prompts from that audit |
| Bn, Cn, Pn, Rn, Tn | Items in the globe engine's backlog |

**Babylon.js 8.56.2 facts the plan relies on:**

- **Large-world rendering.** Both engines are created with
  `useLargeWorldRendering: true`. There is no setting.
- **The offset override.** Floating origin overrides each `world` matrix
  write (`Materials/floatingOriginMatrixOverrides.js`). `OffsetWorldToRef`
  calls `markAsUpdated` (`uniformBuffer.js:561–570`).
- **The early return.** `UniformBuffer.update` returns early when nothing
  changed (`uniformBuffer.js:420–423`).
- **The eye flag.** Shadow generators set `eyeAtCamera` back to true after
  their pass (`shadowGenerator.js:766`).
- **The candidate walk.** `_evaluateActiveMeshes` calls `getTotalVertices()`
  and `isReady()` before `isEnabled()` (`scene.js:3817–3835`). The renderer
  now offers only enabled meshes.
- **Draw order.** The default opaque sort is `PainterSortCompare`, by
  material. `frontToBackSortCompare` alone does nothing for opaque meshes,
  because Babylon measures distances only for see-through ones.

**Globe engine floors.** These are the engine audit's own estimates:

| Measure | Now | Floor |
| --- | --- | --- |
| Moving frame's main thread, app drag | 4.3 ms at M5 1×; about 13 ms at 4× | About 0.5 ms; about 2 ms at 4× |
| GPU memory | 562 MiB, on macOS's count | 100–150 MiB |

- **The atlas's share of GPU memory.** 307.5 MiB of 385.9 MiB, measured on
  WebGPU for the default map. It is allocated whole at start; the opening
  view used 246 of its 729 pages.
- **How the moving-frame floor is reached:**
  - O(1) draw submission, with static uniforms and render bundles;
  - selection read from a small GPU feedback image.

## 10. What to send back

1. **The target and the arithmetic (H0).** Your verdict, in under 200 words.
2. **H1–H6.** For each, rank the 2–4 options you would pursue. For each
   option, give:
   - the expected gain on an SD835, as a range in ms per frame of main thread
     or GPU;
   - your confidence (high, medium or low) and why;
   - the cost (S, M, L or XL);
   - its exactness class: bit-identical, sub-pixel, visibly equivalent, or a
     quality trade;
   - the cheapest experiment that would confirm it or kill it;
   - what result would kill it.
3. **A plan for the next 4–6 weeks,** assuming a phone arrives in week 1.
   Separate what the flight app can do alone from what the engine must do.
4. **Ideas we have not listed,** especially from WebGL2 map or game engines
   that ship on Android.
5. **The three places where we are most likely wrong.**

Mark every point that depends on a browser or driver fact you are unsure
of.
