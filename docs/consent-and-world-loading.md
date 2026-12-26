# Placement consent and aircraft-local streaming

Aircraft switches and saved flights preserve absolute geodetic pose. Terrain
preparation does not raise aircraft to clear nearby hills or preserve AGL against
a newly sampled ground height. Every nonphysical relocation needs a fresh Yes/No
confirmation showing destination, altitude and reason. Native physics/contact
motion and floating-origin coordinate changes are separate operations.

`createFlightPlacementCoordinator` owns confirmation lifetime and focus;
`createFlightRegionPreparation` owns one cancellable region demand through
preparation and subsequent flight. The engine's additive `prepareTerrainRegion`
API supplies local minimum/final readiness, ground evidence and estimated remaining
work independently of the render camera. Other Earth consumers retain their
existing `prepareTerrain` behavior.

## Loading regions

Two tunable profiles live in Map → Detail. Drones use a sphere with a 15 m base,
body-size scaling and 1.5 seconds of travel, capped at 100 m. Planes use a 200 m
base sphere, scaled by body size and capped at 1,000 m. Their cone follows actual
3D ground velocity above 0.5 m/s, with a 15° half-angle and five-second horizon,
capped at 10 km. The sphere has first priority, followed by forward cone distance.
Loaded body bounds can enlarge a preparation before its readiness is accepted.

Google minimum/final geometric-error targets are 8/1 m for drones and 32/8 m for
planes. Raster terrain zoom targets are 14/16 and 12/14 respectively. These are
initial tuning values, not measured physical safety guarantees. Where the map
has nothing finer than a target, its finest detail is ready: a Google tile with
no finer children, or raster elevation at the finest level the map shows or its
source has (zoom 15 for the default source). A spawn waits only for detail the
map has and has not yet drawn inside the region, never for detail that does not
exist. A separate vertical column finds the ground directly under the aircraft,
even when the sphere is high above it. During placement Fly keeps that ground
at the requested detail through altitude adjustments so a coarse tile cannot
repeatedly replace a finer one. After placement the normal flight region takes over.

Regions follow the aircraft during flight without a map-readiness pause. A sphere
is a streaming volume, not an empty bubble that must fit above every surface.
Deprecated low-spawn parameters remain registered for preference compatibility;
they no longer change the World-detail rail or impose the old global hold.

Map → Detail → Show loading region draws the region in the world: the sphere as a
faint cyan shell with rings, the cone as cyan rings and lines, the ground inside
them tinted red, deepest where it meets their boundary, and an amber box around
each map tile the region still waits for. While preparing (the default) shows it
while the loading card waits and hides it when the aircraft starts; Always keeps
it during flight, following the aircraft; Off never shows it. Amber boxes are why
a spawn waits; red ground with no amber box is ready.

## Controls and recovery

The central loading card is nonmodal. Initialized UI and camera controls remain
available while physics waits. Spawn now anyway is offered only once the aircraft
and its physics exist; it cannot bypass their initialization, and it waives only
this operation's map wait. It never samples a new height: an absolute
destination, switch or saved flight keeps its altitude, and a new above-ground
start keeps the aircraft's own altitude until its ground is known, then the
ground-relative altitude the card shows. The card states that altitude and how
far it is above or below the ground loaded so far. Teleport above ground appears
only when that ground is known and the aircraft is lower than standing on it; it asks, through
the usual question, to raise the aircraft to stand just above it. No keeps the
card. Downloads continue afterward.

Terrain that appears through an aircraft creates a proposal, not an altitude
write, unless the move is small. A move of at most "Move onto the ground without
asking" (`osfs.ground.automaticMoveMeters`, 1 m by default, up or down) is made
at once, the same way Yes would make it, and nothing is shown; zero asks about
every move. The cut-off is measured against the topmost surface, so an
aircraft whose wheels or legs are less than that distance under the top of a
bridge deck is lifted onto the deck too. This stays so until the ground is
searched for downward from the aircraft instead of from the top.
A larger move is asked. One small card at the bottom of the screen asks it: "Inside terrain",
how far the ground is above (or, after a lower refinement, below) the
aircraft, and Stay here or Move up (Move down). Pausing and resuming around
another prompt does not answer it. While the question holds physics the pause
buttons show paused, and play answers Stay here. An aircraft standing on its ground (its lowest
contact within 2 cm of JSBSim's floor, or pressed into it) keeps that floor and
keeps flying while asked: its props keep turning and nothing drops it. Any other
aircraft is held, with native support withheld, until the pilot answers.

Stay here acknowledges the current overlap and gives the aircraft back
the floor it had: the one it stands on, or the last one under a flying aircraft,
so it can still land where the ground was. Containing-world collision hits are
withheld until the overlap ends: the aircraft's complete contact/hull footprint
clears the real surface, or the surface under the aircraft comes back down to
that floor. An aircraft without a trusted floor, such as one placed below its
support, flies on with native support withheld. Tile revisions do not reset this
acknowledgement. Meanwhile a compact status says contact resumes once the
aircraft is clear, and still offers Move up; No keeps the status
and the position. Ordinary collision behavior resumes after exit. Actual terrain
remains visible and available to readiness/HUD diagnostics.

A hard ground impact stops physics before the step that would load the
contacts' springs with it: the aircraft's lowest contact, by its attitude, is
more than 0.5 m under JSBSim's floor. It does not pause. The same card at the
bottom of the screen says "Hard impact" and how deep, and offers Resume or
Move up by that depth plus 10 cm. Physics and engine sound hold until one is
chosen; the pause buttons show paused, and play answers Resume. Both stop the
aircraft's fall, which was the impact, and keep its speed along the ground.
Resume flies on from where it stopped, on a floor held under its lowest
contact, as Stay here does, until it is clear of the surface, so the next step
cannot stop on the same impact again. Move up asks through the usual question,
then lifts it straight up and lets it settle onto the same ground; a banked or
pitched aircraft is not asked about that ground again. The bug report's
flight state names the last fault, how many there were, the last impact's depth
and contact, and what the card shows.

A finer surface under an aircraft standing on its ground is a "surface
refinement" proposal, asked only when it moves the ground further than the
cut-off above. A drone hovering a few
centimetres up to land is flying, not standing, so a finer map under it is not
asked about unless it comes up through its legs. Accepting a refinement moves
only the aircraft's height by the difference, from where it is now: velocities,
gear compression and integrator history carry on. Other accepted moves
reinitialize JSBSim at the new height, keeping lateral motion and removing only
downward velocity. Declining a lower surface leaves the aircraft to settle onto
it under physics.

Placement is judged by the contacts too. After a reset, an aircraft standing on
the ground under it is not asked to move, even when its nominal stance is
higher than where its springs actually settle it.

JSBSim is never initialized on a floor above the aircraft's support. Its
initial-condition run settles the contacts and seeds the integrators, so a floor
above the gear would launch the aircraft on the first step. A location reset or
saved flight that starts more than 1 mm below its support (ground plus the
stance's clearance at its roll and pitch) gives JSBSim ground 10 km below
instead, and the terrain contact then asks about placement. The engine test stand
is the exception: it is held down, so it is always placed standing on its gear.

The camera begins overhead for world entry and approved destination moves. It
orbits and zooms around the aircraft while the map loads. Once minimum coverage
and the requested ground detail are ready, it eases into the chosen aircraft
view. It aims to arrive 0.5 seconds before the estimated final detail. Without
an estimate the approach takes three seconds. Early completion shortens the
approach smoothly. If loading takes longer, the camera waits at the destination.

A gesture holds the view. Once final detail is ready and the pilot has let go
for 0.6 seconds, the camera comes down from there in 1.5 seconds. Another drag,
swipe, stick input, phone pad input or gliding orbit holds it again. If finer
detail is unavailable, minimum coverage is enough for the return. Choosing
**Spawn now anyway** bypasses the map wait even if the pilot moves the camera
again. Explicit view selection and reduced motion use the aircraft view
immediately.

An aircraft switch confirmed during initial loading pauses the flight. The
switch waits for the first placement so it can keep that position and view.

## Verification

Focused tests cover absolute-altitude restoration, fresh consent and cancellation,
loading overrides, local region readiness, off-camera coverage, cone direction,
camera timing/takeover, underground contact/collision restoration, refinement
acceptance and initial terrain below the support.
`src/flight/drone/droneLanding.integration.test.ts` lands the Mini 2 and Air 2S
on real JSBSim while the map sharpens and drops out under them, with a pilot who
answers each question after 1.5 s, and checks physics never pauses and the drone
never loses the ground it stands on. Other physics tests that build a
terrain contact answer Yes to every proposal at once
(`src/flight/testing/acceptTerrainRelocations.ts`), as a pilot who always accepts. The offline
aircraft-switch check uses actual physics and models, and explicitly clicks Spawn
now anyway because its fallback globe does not validate live map coverage.

For local testing run `cd ~/gh/0sfs/fly && npm run dev` and open
`https://localhost:7470/fly/test/spawn-loading`, the task's Test-tab checklist
(`build/test-plans/spawn-loading.json`); Finish → Download feedback exports the
selected diagnostic snapshots and observations. In addition
to switching Mini2 → Air2S near ground, try delayed loading, looking away during
preparation, moving the camera before the map is ready, declining a teleport,
and resuming inside coarse terrain. Screenshot
fixtures demonstrate UI layout; live map quality and timing still need manual
evaluation on the intended device/network.
