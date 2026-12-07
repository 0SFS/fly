# W0 flight routes

Open `/fly/?dev=1&route=cruise&flightPerf=1`,
`/fly/?dev=1&route=low&flightPerf=1` or `/fly/?dev=1&route=coastal&flightPerf=1`.
Without `dev=1`, `route` is ignored. The route enables `flightPerf` recording
even when that flag is omitted.

Cruise and low start at **37.91° N, 121.285° W**, over southern Stockton,
California, heading **000° true** at **110 kt** in the **Cessna 172**. Cruise
starts 1,500 m above the initially prepared ground; low starts 150 m above it.
The autopilot holds that fixed MSL altitude (initial ground plus clearance),
heading and airspeed. A route-only outer altitude controller supplies pitch
targets to the existing attitude autopilot. It pauses after 180 simulated
seconds of accepted physics steps: 10,800 at the default 60 Hz, 21,600 at
120 Hz. The result records the rate (`physicsHz`, `fixedDtSeconds`) and the
Physics setting, so compare routes only at the same rate. Loading, terrain
holds and pauses do not advance this clock; the wall duration may be longer.

The start, aircraft, autopilot axes and initial throttle (0.65) are forced for
the visit. Saved-flight resume and saving are disabled for this visit; stored
preferences and the previous saved flight are retained. Google is the required
map source. Other effective settings are recorded beside the flight, so a
renderer or detail comparison can be reproduced.

These coordinates are a **candidate flat-ground track**, not verified Google
coverage. A live flight must confirm both Google tiles and terrain over the
whole actual path before this becomes a W0 baseline. The roughly 10 km northward
track is an estimate at 110 kt in still air. Inspect the recorded ground heights,
missing terrain, screenshots, heading and altitude errors. `coverageValidation`
stays `unverified`; the harness does not turn sampled heights into a coverage
claim.

## Coastal route

`route=coastal` measures the ocean surface and the coastline's distance fields.
It starts at **26.10° N, 80.188° W**, on the flat west side of Fort Lauderdale,
Florida, heading **090° true** at **110 kt** in the **Cessna 172**, 300 m above
the initially prepared ground. Its roughly 10 km pass Port Everglades and the
Intracoastal Waterway, then cross the Atlantic shore about 147 s in and end
about 2 km offshore. 300 m clears the city's towers, the tallest about 150 m.
Everything else (autopilot, clock, tracking limits, forced settings) is as for
the other routes. The installed-JSBSim test holds it within 13.96 m and 1.08°.

The start also makes the coastline rebuild during the measured flight. At the
default 10 km coast buffer, the detail window below 35 km uses z = 10 tiles,
35 km wide at this latitude. The window's origin is floored, so a camera at the
start is 0.91 of a tile into its column. Flying east, it reaches 1.15 tiles from
the window's centre after about 8.4 km, or 149 s: the window moves, its new
tiles are fetched and its distance field is rebuilt, in a worker where the host
supplies one. The arrival camera comes down from 3 km straight above the start,
so the window opens in the start's column. A window opened more than about 3 km
east of the start would not move.

The `map/coastline` profiler section is the coastline's main-thread time in a
frame: window moves, rasterizing tiles and uploading fields. A worker's reply
is adopted between frames, outside the sections. `--trace-frames=12000` shows
whether `map/coastline` makes the slowest frames slow.

These coordinates are a candidate, like the others: a live flight must confirm
Google coverage, the ground profile and the shore crossing.

## Phase 0 comparisons (E1)

The weather plan's E1 flies each route with aerial perspective on and off, and
with the ocean surface and flat. `--set=id=value` applies one setting to every
run's visit, through the app's `set.` query; repeat it for more. The report
records the values under `settings`, and a route also records every effective
setting. Credentials are refused: the key still comes only from the environment.

```sh
cd ~/gh/0sfs/fly
node scripts/profile-flight.mjs --route=coastal --runs=webgpu-webgpu,webgl2-canvas2d
node scripts/profile-flight.mjs --route=coastal --runs=webgpu-webgpu,webgl2-canvas2d --set=sky.atmosphere.aerialPerspective=off
node scripts/profile-flight.mjs --route=coastal --runs=webgpu-webgpu,webgl2-canvas2d --set=map.ocean=flat
```

Repeat with `--route=low` and `--route=cruise`. Each run takes about four
minutes: loading, then 180 simulated seconds. The nine commands, two runs each,
take about 75 minutes on power. Compare a setting only within one route and
renderer.

`--gl-counts` slows the frame, so a route refuses it. Count uniform calls on an
ordinary profile, where uniform buffers are off and on:

```sh
node scripts/profile-flight.mjs --runs=webgl2-canvas2d,webgl2-canvas2d-ubo --gl-counts
node scripts/profile-flight.mjs --runs=webgl2-canvas2d,webgl2-canvas2d-ubo --gl-counts --set=sky.atmosphere.aerialPerspective=off
```

On a phone, start `npm run dev`, then open its network address with the Google
key already saved on the phone and the render scale locked, for example
`/fly/?dev=1&route=coastal&flightPerf=1&set.renderer.resolutionScale=0.5`. Add
`&set.sky.atmosphere.aerialPerspective=off` or `&set.map.ocean=flat` for the
other configurations. When the route pauses, read
`window.osfsFlightRoute.snapshot().status` and
`window.osfsFrameProfiler.summary()` through Safari's Web Inspector (iPhone)
or `chrome://inspect` (Android).

## Route record

`window.osfsFlightRoute.snapshot()` returns the route, aircraft, fixed MSL
target, actual 1 Hz coordinates/heights/headings, effective non-sensitive
settings, accepted simulation time, maximum tracking errors, and completion or
failure. `window.osfsFlightPerformance` retains up to 65,536 frame samples for a
route; normal flight keeps its existing capacity. The route's frame profiler
uses the same larger window.

Run `node scripts/profile-flight.mjs --route=low --runs=webgpu-webgpu` for a
headed 1280×720 CSS-pixel measurement at the display's pixel ratio. Repeat with
`--route=cruise`. Each configuration gets a fresh profile in the output's
gitignored `build/` tree, deleted on exit. The key is read only from
`GOOGLE_3D_TILES_KEY`, with `FOSS_EARTH_GOOGLE_KEY` as a legacy fallback, then from
those named variables in `.env.local` under `~/gh/foss-earth/app`, `~/gh/UMN-VR/tour`,
or `~/gh/0sfs/fly`. Either environment name beats files; the new name beats the legacy
name across files. It is inserted into
local storage before app startup and excluded from output. `--headless` is an
explicit diagnostic override; those results are labelled ineligible as a
headed baseline. `--timeout=600` bounds the route's wall-clock wait.

Frame timings belong to a power-adapter run. Power runs require the user to
unplug, enable Low Power Mode and fix brightness; the W0 battery harness records
that state and subtracts idle power. This runner does not change system power
settings. No qualified flight or power baseline has been established.

Build before collecting battery data, using an unused output directory:

```sh
node scripts/profile-flight.mjs --route=low --runs=webgpu-webgpu \
  --build-only --out=build/benchmarks/flight-low
```

After preparing an idle baseline with the research battery harness, its flight
wrapper launches this prebuilt directory with `--no-build --headed`. Run that
command from the research checkout, with the same fixed brightness label:

```sh
node scripts/benchmarks/power/flight.mjs --fly=../../0sfs/fly \
  --out=../../0sfs/fly/build/benchmarks/flight-low \
  --baseline=build/benchmarks/power/<idle-run>/power.json \
  --brightness=<fixed-setting> --route=low
```

The wrapper's power window runs from the first accepted simulation step to the
last, with valid battery samples bracketing both boundaries. Building and
initial loading are outside that window; terrain holds during the route remain
in its wall time. A failed route or missing power evidence cannot qualify.
Whole-route map coverage still needs review.

The report flags tracking outside 20 m of target MSL altitude or 5° of target
heading. These are diagnostic tolerances set before live measurement; a
completed route outside them still needs controller tuning and a new run.
Missing or failed Google startup is an error, rather than a fallback baseline.

The first live low-route diagnostic completed all steps but reached 35.14 m
altitude error, exceeding the 20 m limit. Its recording is not a baseline.
The route-only controller now corrects the placement attitude's initial climb
sooner, learns the level-flight bias faster, and prevents integral windup at
the existing ±12° pitch limit. The 20 m altitude and 5° heading limits remain
unchanged. Installed-JSBSim tests reproduce the original low failure exactly,
then check all 21,600 steps through the actual autopilot and control boundary:

| Route / initial airspeed | Maximum altitude error after tuning |
| --- | ---: |
| low / 110 kt | 13.97 m |
| cruise / 110 kt | 13.36 m |
| low / 100 kt | 14.42 m |
| low / 120 kt | 12.25 m |

These are flight correctness simulations without a renderer, network or timing
benchmark. Live tracking and whole-route coverage still need verification in
the user's next agreed exclusive window. Cruise is not yet measured live.
