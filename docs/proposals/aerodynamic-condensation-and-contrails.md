# Aircraft condensation and contrails

## Purpose

Add two aircraft-generated cloud effects to 0SFS flight. Aerodynamic condensation forms where the airframe accelerates and expands moist air enough to cool it to saturation. Exhaust contrails form when hot, water-rich engine exhaust mixes with cold ambient air and reaches liquid-water saturation. Each effect must respond to atmospheric state and aircraft state, have a clear gameplay default and a realistic mode, and remain within a small, explicitly measured rendering and CPU budget.

The effects are visual only. They must never add aerodynamic forces, change engine behavior, consume fuel, change the atmosphere, or become an input to weather or flight dynamics. The atmospheric calculations decide where and when to render a bounded visual effect. A full CFD solver, cloud microphysics solver, or volume simulation is outside the runtime design.

## Evidence and physical distinctions

In-flight condensation photographs show flow structures including attached flow, separation, vortices, expansion regions, and shock waves. NASA's *Patterns in the Sky* correlates observed patterns with local flow calculations and water-vapor saturation. NASA's F/A-18 studies show that high-angle-of-attack leading-edge-extension vortices change with angle of attack and sideslip. The visible cloud is therefore evidence of a local flow and moisture condition, not a generic consequence of high AoA by itself. [NASA SP-514](https://ntrs.nasa.gov/citations/19950024579) · [NASA F/A-18 water-tunnel study](https://ntrs.nasa.gov/citations/19910017812) · [NASA F-18 HARV condensation photographs](https://ntrs.nasa.gov/api/citations/19890002348/downloads/19890002348.pdf#page=11)

Aerodynamic condensation begins with pressure reduction and approximately adiabatic expansion in accelerated flow. Local static temperature falls as local pressure falls. When the local water-vapor partial pressure reaches liquid saturation, droplets may form on available condensation nuclei. A practical first-order effect needs local pressure coefficient or an authored pressure-ratio model, freestream temperature, and freestream humidity. Angle of attack, sideslip, Mach number, lift/loading, and aircraft geometry determine where the relevant low-pressure regions occur. A three-axis plot of ambient temperature, relative humidity, and pressure alone cannot fully describe this process because it omits the airframe's local pressure field.

For a perfect-gas, isentropic expansion from ambient pressure \(p_\infty\), temperature \(T_\infty\), and fixed water-vapor mole fraction, a local pressure ratio \(r=p_\mathrm{local}/p_\infty\) gives the initial approximation

\[
T_\mathrm{local}=T_\infty r^{(\gamma-1)/\gamma},\qquad
e_\mathrm{local}=e_\infty r,\qquad
e_\infty=RH_w e_{sw}(T_\infty).
\]

Here \(e_{sw}\) is saturation vapor pressure over liquid water and \(RH_w\) is relative humidity with respect to liquid water. Condensation onset is approached when \(e_\mathrm{local}/e_{sw}(T_\mathrm{local})\geq 1\). This is a thermodynamic onset indicator, not a calculation of particle size, optical depth, or the entire visible cloud. For this idealized pressure-ratio model the onset boundary expressed in ambient temperature and relative humidity is approximately independent of absolute ambient pressure. Pressure still matters through the sampled atmosphere, compressible flow regime, aerodynamic loads and geometry model, and through the engine contrail criterion. Do not present the aerodynamic slice as having a strong direct pressure dependence when its assumptions cancel that dependence.

Exhaust contrails use the Schmidt–Appleman mixing criterion. Hot moist exhaust and ambient air mix approximately isobarically. In a water-vapor partial-pressure versus temperature plot, the mixing path is approximated as a straight line. It forms visible droplets if this line intersects liquid saturation. Its slope depends on ambient pressure, exhaust water emission, fuel heat release and propulsion efficiency. Initial droplets freeze rapidly in sufficiently cold exhaust. Persistence after the exhaust plume cools depends on ambient ice-relative humidity. Formation and persistence are separate decisions. [Schumann 1996](https://elib.dlr.de/32128/1/mz-96.pdf) · [Kärcher et al. 2009, formation physics](https://doi.org/10.1175/2008JAS2767.1) · [Kärcher et al. 2009, microphysics and optics](https://doi.org/10.1175/2008JAS2768.1)

The saturation-pressure implementation should use a documented, tested approximation or a precomputed lookup derived from Murphy and Koop's liquid-water and ice equations. The lookup is small, shared, and independent of aircraft. It is appropriate to precompute a one-dimensional temperature table for liquid and ice saturation and optionally a small one-dimensional table of Schmidt–Appleman tangent conditions. It is not appropriate to precompute an aircraft × temperature × humidity × pressure × Mach × AoA table. [Murphy and Koop 2005](https://doi.org/10.1256/qj.04.94) · [UCAR vapor-pressure formulations](https://www.eol.ucar.edu/data-software/conventions-and-standards/water-vapor-pressure-formulations)

## Product behavior

The flight app gains an **Atmosphere** tab. It contains the live effect controls, atmospheric inputs or live sampled conditions where available, and an interactive temperature–humidity phase graph. The graph is a diagnostic and control surface for the same calculations used at runtime, not an independently implemented illustration.

The default mode is **Gameplay**. It favors seeing the signature effects during memorable maneuvers while retaining coherent dependence on weather and flight conditions. It can use calibrated artist multipliers, softened activation, and more generous but bounded density. **Realistic** mode uses the thermodynamic thresholds and conservative authored flow profiles without a gameplay multiplier. The mode name and tooltip must make clear that the aerodynamic flow field is a reduced model and the contrail persistence is a parameterized result, not CFD or a climate model.

Users can enable or disable aerodynamic condensation and exhaust contrails independently, select Gameplay or Realistic, inspect/edit ambient temperature, pressure and humidity, and adjust effect visibility. Live atmosphere values should be used when the host provides them. Manual values must be explicit overrides with a visible indication, so the user can tell whether the preview represents live weather or manual conditions. Changing a mode or setting applies immediately, including in a paused view.

The phase graph plots ambient temperature on the horizontal axis and relative humidity with respect to liquid water on the vertical axis for the aerodynamic layer. A second mode/layer can show the contrail formation and persistence regions, with the latter expressed as relative humidity with respect to ice. Controls select the current pressure, Mach number, AoA, sideslip and flow-profile family or aircraft profile. A marker shows the current or manually selected ambient point. Regions must be labeled by effect and threshold. Use distinct visual treatments for aerodynamic onset, exhaust formation and persistent-eligible exhaust. Do not plot multiple unlabelled boundaries as though they were one shared phase surface.

The graph should expose the dimensions that matter without asking users to author aircraft CFD data. Pressure is a selector for the atmospheric slice. Mach, AoA, sideslip and profile alter the aerodynamic slice. Contrail engine/fuel parameters alter the exhaust boundary. In Realistic mode the axes and curves use physical units and thresholds. In Gameplay mode the graph also shows the adjusted activation/visibility boundary so the effect is explainable.

## Scope

### In scope

- Aerodynamic condensation associated with accelerated flow over lifting surfaces, leading-edge extensions, local separation/vortices and selected tips.
- Short-lived droplets close to the aircraft and advected, rapidly dissipating aerodynamic wake elements.
- Exhaust contrails from configured engine exhaust locations, including young-contrail formation and a bounded persistent trail when ambient conditions allow persistence.
- Independent visual toggles and a shared performance quality budget.
- Gameplay and Realistic presets plus manual weather and profile controls.
- A phase graph with live/manual marker and clearly distinct aerodynamic and exhaust conditions.
- A measured low-cost rendering path and optional precomputed thermodynamic lookup tables.
- No effect resources when disabled, subject to the package's normal disposal lifecycle.

### Out of scope

- Full Navier–Stokes or CFD flow around arbitrary aircraft at runtime.
- Particle-resolved nucleation, ice crystal morphology, soot chemistry, or radiative forcing.
- Prediction or representation of climate impact.
- Automatic mesh scanning as a substitute for authored aircraft data.
- Modification of flight forces, atmosphere, fuel flow, visibility logic for unrelated systems, or engine operation.
- Guaranteed aircraft-specific flow visualization for arbitrary third-party meshes lacking profiles.

## Model design

### Common atmosphere input

Define one immutable, unit-explicit snapshot shared by the settings preview and renderer. At minimum it carries ambient static temperature in kelvin, ambient pressure in pascals, relative humidity over liquid water, and relative humidity over ice or enough information to derive it from vapor partial pressure. It also carries source/validity metadata such as live, manual, unavailable or stale. Humidity conventions must be explicit because RH over ice and RH over liquid water differ below freezing.

The existing flight/sky/weather owners should be checked for trustworthy local values before adding new storage. Standard-atmosphere temperature and pressure alone do not imply humidity. Until a weather provider actually supplies humidity, expose a manual humidity setting and do not silently invent a realistic live value. Keep humidity in an atmosphere/weather owner if such a shared contract is introduced. Keep condensation response and rendering controls in Flight settings. Avoid a second conflicting source of pressure/temperature where FDM telemetry or host atmosphere is already authoritative.

### Saturation lookup

Implement a shared saturation helper that evaluates \(e_{sw}(T)\) and \(e_{si}(T)\). Candidate implementations are direct compact formulas for cold and temperate ranges or a typed-array table with linear interpolation. Choose by measured cost and error, not by assumption. If table-backed, store values in Float32 or Float64 as needed, with a documented temperature range and fixed step. Clamp or return unavailable outside the validated range instead of extrapolating silently. Generate/reference the table deterministically from checked-in equations; do not require a network at build or runtime.

The lookup must preserve monotonicity, finite positive pressure, and documented relative error against Murphy–Koop reference values over the game's supported range. Do not use a warm-weather Magnus approximation outside its documented domain for cold contrail temperatures. A shared table is small and amortized across every aircraft.

### Aerodynamic onset

Represent the aircraft's reduced pressure field with an authored **condensation flow profile**, independent of visual mesh tessellation. A profile has named regions such as wing suction surface, leading-edge extension, wingtip/vortex core, and optional high-lift device region. Each region specifies a local-pressure response or bounded pressure ratio as a function of Mach, AoA, sideslip, load proxy and optional control configuration. It also specifies anchor geometry or emitter coordinates in aircraft-local meters, influence length/width, residence/fade scale, and a normalized visibility weight. Exact field representation is selected after profile-format validation. The initial representation should favor a small number of analytic regions or a compact tabulated coefficient curve, not a volumetric grid.

For subsonic attached flow, an authored pressure coefficient \(C_p\) can produce a local pressure estimate \(p_\mathrm{local}=p_\infty(1+q_\infty C_p/p_\infty)\), where \(q_\infty=\tfrac12\rho V^2\). For a compressible profile, local pressure/temperature may instead come from an authored bounded pressure ratio and the isentropic relation. The profile must define how Mach and control state are handled. Clamp local pressure ratios to physically and numerically valid bounds, preserve positivity, and avoid a Prandtl–Glauert singularity at transonic Mach. Apply a separate transonic correction or fall back to a capped authored profile. Shock-related patterns need an explicit profile if represented.

Compute the local saturation ratio using local temperature and local vapor pressure. Produce a formation weight from a smooth, bounded ramp above onset, with separate tuning for Gameplay and Realistic. No expensive `pow`, `exp`, or log calls need run per emitter at frame rate if the profiles and lookup permit precomputed coefficients or a sufficiently low update rate. Prefer a shared small lookup for thermodynamics and a few scalar operations for each active region.

AoA must not be a single binary switch. It changes authored suction/vortex strength and location; observed LEX vortex behavior depends on AoA and sideslip. Load factor or dynamic pressure may act as a profile input when its source and meaning are well defined. If native AoA or sideslip is missing, the region should degrade to its valid baseline profile and must not read an unrelated display/HUD estimate.

At high AoA, regional emitters create a connected sheet or clustered billows in the region's wake. Wingtip condensation follows the wingtip/vortex-core profile and can trail behind the tip. If the modeled saturation weight is zero, no new aerodynamic droplets are emitted. Existing elements fade or evaporate according to their bounded lifetime and local condition. Gameplay mode may soften the threshold and increase visibility but should still vary predictably with temperature and humidity.

### Exhaust formation and persistence

Each eligible engine needs an exhaust origin, direction, and propulsion/fuel profile. Reuse the aircraft's existing declared engine visual attachment and exhaust state where possible. An engine profile should expose only the parameters needed by the reduced mixing model, such as water emission index, fuel heat release, overall propulsion efficiency, and a fraction of combustion heat available to the plume. Values need source/uncertainty tags. Missing data receives a documented representative profile with conservative validity; do not label an inferred value as measured.

Use the Schmidt–Appleman mixing-line slope

\[
G=\frac{EI_{H_2O}c_p p_\infty}{\epsilon Q(1-\eta)}
\]

with consistent units, where \(EI_{H_2O}\) is exhaust water per mass fuel, \(c_p\) is air heat capacity, \(\epsilon\) is the water/dry-air molar-mass ratio, \(Q\) is fuel heat release per mass fuel, and \(\eta\) is overall propulsion efficiency. The implementation should follow the cited derivation and unit checks. Determine if the line from ambient vapor conditions reaches liquid saturation. This can be found with a precomputed threshold curve/tangent lookup or a low-frequency bounded calculation. A binary threshold is sufficient for initial formation. A smooth formation weight may be used for visual stability, provided the realistic threshold remains represented accurately.

Determine persistence eligibility separately using ambient ice saturation. Ambient ice supersaturation (RHi above 100%) supports continued ice growth; RHi below 100% leads to eventual sublimation. In the intermediate visual model, use a controlled lifetime/fade model keyed to ice-relative humidity and wind/shear if these are available. Do not fake indefinite persistence merely because a young contrail formed. If the simulation lacks wind/shear, use a bounded deterministic drift and note the omission in diagnostic help.

Contrail emission should follow engine operation and fuel/emission state. Use real fuel flow when available or a clearly declared proxy such as measured thrust/power only where no fuel-flow channel exists. Do not emit a realistic hot-engine contrail from an unlit engine because throttle alone is high. When the engine stops, stop births and let existing trails fade or persist according to their age and persistence state.

The long trail's spatial samples should be born in world/ECEF coordinates or in a rebase-invariant world frame. Do not keep only aircraft-local points, which would drag the entire trail with the aircraft. Wind advection is a separate bounded update and may be omitted initially; a fixed-world trail is preferable to incorrect aircraft-attached behavior.

### Gameplay and Realistic response

Both modes use the same base physics functions and display profile data. Gameplay adjusts a small set of named response parameters: activation softness/offset, visibility gain, width/density, and persistence fade. Realistic uses a unity thermodynamic threshold and conservative visibility calibrated against NASA photo classes or other cited observations. No mode duplicates thermodynamics in UI-specific code.

Gameplay defaults should expose representative maneuver condensation in appropriately humid air, including low-altitude humid conditions if desired, and engine trails at cruise where the engine/environment criterion is met. The goal is a satisfying effect, not making every maneuver vaporize in dry air. Record each intentional bias and its graph boundary. The settings should permit users to turn off either effect and move toward stricter realism without editing aircraft data.

## Aircraft profile contract

Profiles live with aircraft or in a shared aircraft visualization schema with a stable version. They are data-only, validated at load time, and contain no executable per-aircraft callback. At minimum, an aerodynamic profile identifies:

- Profile id and schema version.
- Aircraft family/model coverage and provenance/uncertainty for coefficients.
- Local-space anchor or region geometry in SI units.
- Control/condition response bounds for Mach, AoA and sideslip.
- Local pressure ratio or pressure-coefficient model, including transonic limits.
- Region width/length/offset and saturation-to-visibility calibration.
- Whether the region is a surface sheet, free vortex or wake source.
- Per-region and total effect limits.

Missing profiles use a conservative generic lifting-surface profile based on wings and declared tips only if the aircraft metadata provides trustworthy dimensions/anchors. Otherwise only exhaust trails with declared engine exits can render. Never infer aerodynamics from every mesh vertex each frame. Aircraft profile switching disposes or rebinds bounded profile data without leaking buffers. Profile validation is performed at load/authoring time, not in the per-frame loop.

An eventual data-authoring tool should preview the profile against aircraft axes and sampled thermodynamic cases. It is not a prerequisite for the first effect. Profiles should be calibrated first for one fighter with LEX and one conventional wing, then one GA aircraft, to confirm fallback behavior and avoid a fighter-only implementation.

## Runtime and rendering architecture

### Ownership and update cadence

The Flight app owns activation, flight telemetry, quality policy, and the Atmosphere tab. Aircraft visual construction owns per-aircraft profile binding and engine exit mapping. A shared condensation runtime module owns thermodynamic evaluation, deterministic emission scheduling, fixed-capacity history, and renderer-facing snapshots. A renderer module owns Babylon materials, GPU buffers and disposal. Atmospheric data remains owned by the existing weather/atmosphere authority.

Use the accepted simulation-step or visual-frame host that already supplies a coherent flight snapshot. Do not call FDM/WASM from the rendering loop to fetch one more value. Do not run condensation work at the physics fixed-step rate. Schedule expensive/nonvisual evaluation at a modest fixed cadence, initially 10–20 Hz, and interpolate presentation if needed. The rendering shader handles cheap age, size and opacity evolution. Avoid allocating objects, arrays, vectors, closures, or per-frame observables in the hot path. Use preallocated typed arrays and fixed pools.

Effects are lazy. When both effects are disabled or no camera/profile/valid state exists, do not allocate particle history, build shader programs, upload buffers, or request extra render frames. When disabled, release resources following the established visual disposal policy. Changes while paused update settings and visibility immediately, while zero-motion paused frames do not repeatedly submit unchanged GPU data.

### Geometry strategy

Render near-airframe condensation as one bounded box volume with a static, code-authored 3D density lookup. The compact RG8 table describes a connected wing sheet and separate tip-vortex wakes; it is a visual shape mask, not an aircraft/weather thermodynamics table. The low-frequency physical evaluation supplies wing and vortex cloudiness scalars. A fragment shader takes eight fixed midpoint samples through the box, integrates soft premultiplied haze, exits early at high opacity, and writes the first cloud depth so the airframe occludes the volume. The table is built once, is independent of weather, and is never uploaded during flight. Keep the texture and covered screen area small, avoid animated per-pixel noise, and do not turn this into per-vortex or per-particle draws.

The renderer requires a 3D texture and therefore targets WebGL 2 and WebGPU. The shape table should stay low resolution and use normalized single- or dual-channel bytes with hardware linear filtering. It must not grow into an aircraft × temperature × humidity × pressure × Mach × AoA cache. Aircraft-specific flow profiles can replace or supplement the generic shape later, but should remain compact and authored independently of visual mesh tessellation.

Long contrails should use a world-anchored ribbon with bounded points and low sample frequency. A trail can be rendered as a camera-facing strip or a small number of tapered segments; do not create a volumetric mesh per interval. Reuse the same material and combine trails where possible. Use alpha blending and depth state consistent with existing transparent effects. Sort cost must remain bounded. Avoid per-frame CPU mesh reconstruction if shader-side age/width on fixed slots or subrange buffer updates meet visual needs.

All effect geometry is non-pickable, shadowless and excluded from collision, aircraft hit detection, and terrain refinement. Explicit camera-distance and frustum culling should prevent offscreen or distant high-cost work. Use scene color management and exposure consistently with the existing cloud/sky and exhaust appearance.

### World coordinates and camera

Flight rendering uses a floating origin and aircraft/world frames. Birth positions for trails must survive floating-origin rebases and camera motion. Keep high-precision world/ECEF positions as Float64 on CPU if necessary, then transform into current scene coordinates immediately before upload using the same validated host transform used by the existing exhaust smoke trail. Do not round Earth-scale coordinates through Float32 matrices. If the shared transform is unavailable or invalid, pause new emission and hide/reset only the unsafe epoch rather than producing NaNs or giant streaks.

External chase, cockpit, orbit, paused and replay views should behave consistently. In cockpit view close droplets should not obscure instruments or fill the canopy. Expose a camera-distance/fade rule and a small cockpit visibility multiplier. Do not draw cockpit-interior condensation as an airframe exterior effect.

### Hard performance limits

These are proposed admission limits for a first implementation and must be validated on a representative phone/tablet GPU, desktop integrated GPU, and headset where supported. Tighten them if profiling shows a worse frame-time tradeoff. Any change that raises them needs an explicit measured case.

| Resource or work | Initial hard limit |
|---|---:|
| Thermodynamic/profile evaluation | At most 20 Hz per aircraft, shared with graph preview when possible |
| Aerodynamic source regions evaluated | 32 per aircraft per update |
| Live near-airframe instances | 128 per aircraft |
| Live persistent trail points | 256 total per local aircraft across all engines |
| Active contrail engine emitters | 8 per aircraft |
| Effect draw calls | 2 per local aircraft target, shared materials |
| CPU allocations in steady-state update | 0 |
| Per-update transient allocations | 0 |
| Per-frame GPU buffer upload | Only changed fixed ranges; target under 64 KiB |
| GPU memory for effect pools | Target under 256 KiB per local aircraft, excluding shared texture/material |
| Thermodynamic lookup storage | Target under 64 KiB, shared globally |
| Baseline frame-time impact | Target below 0.25 ms CPU and 0.5 ms GPU at 1080p on reference mobile device with normal default density |
| Stress frame-time impact | Target below 0.5 ms CPU and 1.0 ms GPU at 1080p with maximum allowed quality |

These are release gates to measure, not claims already established. Measure at realistic camera distances, when clouds overlap bright sky, and under the worst overdraw view. GPU fill and alpha overdraw can dominate draw-call cost. Use a hard projected-pixel or distance budget and a screen-space density ceiling. If the budget is exceeded, reduce emission/coverage and then quality before reducing correctness of the thermodynamic threshold.

### Performance degradation and suspension

Expose Low/Standard/High quality or a single density/budget control only if the existing settings pattern supports it without multiplying controls. The base profile and threshold remain the same. Quality changes instance caps, update cadence, projected pixel coverage and trail spacing. The renderer may skip offscreen emitters and fade out far effects. During sustained low frame rate, lower the effect budget using the existing frame-budget policy if available. Hysteresis prevents visible quality flicker.

At zero opacity, disabled state, unsupported shader backend, context loss, hidden tab, or unavailable world transform, skip emission and rendering cleanly. Preserve effects for a short pause if it is visually appropriate, but do not keep generating trail samples while paused. On resume after a large simulation-time discontinuity, prevent a single huge emission burst by resetting the emission accumulator and beginning a new safe trail epoch.

## Settings and graph specification

Add an **Atmosphere** tab in the existing tabbed flight interface. Reuse the existing parameter registry and compact control factories. Add no floating overlay or new top bar. Place the graph in the tab with a compact ? explanation for the equations, assumptions, and sources.

Suggested controls:

| Setting | Type | Initial behavior |
|---|---|---|
| Mode | Gameplay / Realistic | Gameplay by default |
| Aerodynamic condensation | Boolean | On by default in Gameplay, live-applied |
| Exhaust contrails | Boolean | On by default in Gameplay, live-applied |
| Atmospheric source | Live / Manual | Live when complete local values exist; otherwise Manual |
| Ambient temperature | Number with unit °C | Used for manual mode and preview; bounded to validated model domain |
| Ambient pressure | Number with unit hPa | Used for manual mode and preview; positive validated domain |
| Relative humidity | Number / slider, % | RH over water for aerodynamic onset; explain ice-relative conversion for contrails |
| Visibility / density | Number or compact choice | A display control, clearly separate from formation physics in Realistic |
| Profile slice | Aircraft profile / generic | Current aircraft profile by default |
| Graph Mach/AoA/sideslip | Small value controls or live telemetry | Live values by default, manual controls when preview mode is selected |

Avoid making common gameplay conditions require opening the phase graph. The graph uses the same pure model API and allows selecting a point to set manual atmospheric values if the user has Manual selected. Manual overrides remain visible and resettable. Parameter definitions document units, bounds, whether saved, live-apply behavior, and why Gameplay's values differ from Realistic.

The graph should be a lightweight canvas/SVG rendered only when the tab is open or preview inputs change. Do not add a continuously animated chart. Cache sampled curves by model inputs and invalidate only on relevant changes. Compute graph curves at UI cadence, not flight-frame cadence. Draw labeled axes, current marker, curve legends, and a concise status such as “Aerodynamic condensation likely” or “Exhaust trail may persist.” Provide keyboard-accessible equivalent controls and textual status so the plot is not the sole interface.

Graph slice behaviors:

- Aerodynamic layer: plot T versus RHw threshold at current pressure, Mach, AoA, sideslip and selected profile. Explain that pressure's direct effect can cancel in the idealized fixed pressure-ratio case, while pressure can affect the aircraft and atmosphere outside that slice.
- Exhaust layer: show formation boundary for the active engine/fuel profile and pressure. Show a separate ice-persistence region or threshold in RHi. If engine parameters are unknown, label the representative profile.
- Gameplay overlay: display its adjusted visual boundary distinctly from realistic thermodynamic formation.
- Live/manual marker: show current values and source. Disable or visually mark the marker as unavailable when values are missing or stale.
- Interaction: point selection updates manual temperature/humidity only when Manual source is active. Pressure/Mach/AoA sliders update the slice and do not silently alter the sim's atmosphere unless the user is explicitly editing manual weather.

## Settings compatibility and multiplayer

Use versioned setting ids under an `osfs.condensation.*` namespace and registry migrations/defaults. Existing saved records lacking these keys must receive Gameplay defaults without invalidating the record. Boolean effect controls are live. Temperature, pressure and humidity override controls only take effect when Manual is selected. Share only settings already in the established shared-settings contract. Do not place large profile data, transient particle histories, or live telemetry in serialized settings or multiplayer packets.

Where multiplayer replicates visual settings, synchronize only the compact mode/toggles and manual atmosphere values if the product contract expects other players to see the same effects. Each client may render from received state locally. Do not replicate per-frame particle coordinates or every trail vertex. If visual settings are local-only, document this in the UI and shared-settings mapping.

## Validation and acceptance

Validation must include pure numeric checks, renderer lifecycle tests, saved-setting migration checks, browser screenshots for the Atmosphere tab, and measured profiling. Numerical tests are warranted for the threshold model because incorrect humidity conventions or units can invert the effect.

### Thermodynamic checks

- Saturation pressures are positive, finite and monotonic across the supported temperature domain; table interpolation matches its selected Murphy–Koop reference within a declared error tolerance.
- RH conversion between liquid and ice saturation uses a common vapor partial pressure and is tested around freezing and cold contrail temperatures.
- Aerodynamic local pressure and temperature remain positive/finite and respond monotonically to bounded expansion. RH threshold falls as the profile's suction strength increases.
- For a fixed pressure-ratio aerodynamic profile, equivalent RH onset is approximately invariant under absolute pressure changes. This guards against encoding a spurious large pressure dependence into the UI graph.
- Mach/AoA/sideslip profile response is continuous at interpolation knots, bounded at limits, and finite around transonic conditions.
- Schmidt–Appleman formation thresholds match cited/reference calculations over representative pressure and temperature cases within a stated tolerance. Increasing ambient pressure changes the mixing-line slope according to the derivation.
- Exhaust formation and persistence remain separate. A case can form and then fade in ice-subsaturated air, while a formed trail can remain eligible to persist in ice-supersaturated air.
- Invalid/missing humidity, temperature, pressure, engine state or profile data fails closed for new formation and produces no NaNs or unbounded values.

### Visual and functional checks

Use matched aircraft, camera, weather, time step and lighting. Include a fighter with LEX at high AoA, a conventional wingtip case, a GA low-altitude humid case, and an engine contrail at cruise. Include dry-air controls where the realistic effect must not form. Check symmetric and asymmetric sideslip cases where profile data supports them.

Test Gameplay and Realistic with the same inputs. Gameplay must show its documented bias, remain weather-responsive and stay within bounded coverage. Realistic must follow the model threshold, and its graph marker/status must agree with the renderer. The graph and world effect must use one model result path. Verify both toggles independently, all parameter boundaries, Manual/Live source changes, stale or missing values, and saved old settings.

Inspect cockpit, chase and orbit cameras, close-up and distant views, day/dusk/night, sky and terrain backgrounds, transparent overlap, paused/resumed flight, replay/time discontinuity if supported, aircraft switches, effects disabled/enabled, and floating-origin rebases. Check that trails remain at their birth positions after rebasing and do not follow the aircraft rigidly. Confirm effect meshes do not intercept picking, cast shadows or alter collision and aircraft performance.

Take screenshots of the new UI per the repository browser-testing instructions. Provide the screenshot artifact paths and the exact manual test steps. Do not claim visual acceptance based only on unit tests or headless rendering.

### Performance checks

Profile paired builds with effects off and on using a repeatable flight fixture. Hold device, browser, aircraft, camera path, weather, renderer mode, draw resolution and scene residency constant. Measure CPU update time, allocation count, GPU time, draw calls, transparent pixel coverage, buffer upload volume and memory. Include worst-case close-up on billows, many active engine emitters, distant contrails crossing the screen, and maximum Gameplay density.

Record reference devices and OS/browser/GPU, build revision, renderer backend, resolution and camera path. Compare median and high-percentile frame cost after warm-up. The effect passes only if it stays within the table's targets on reference devices or an explicitly revised budget is approved with measured rationale. Test WebGL and WebGPU paths where supported. Keep a performance fixture so later changes catch regressions.

## Rollout plan

1. **Physics reference and pure model.** Implement saturation lookup/reference, RH conversions, aerodynamic onset, exhaust threshold and persistence classification. Add tests and validate units/reference cases before rendering.
2. **Data contract and profile validation.** Add versioned profile schema, bounded generic fallback, first fighter and conventional-wing profiles, then one GA profile. Validate at load time and document uncertainty.
3. **Runtime and renderer.** Add the lazy density-volume draw for aerodynamic haze and bounded trail buffers for exhaust contrails, with culling, disposal, pause/discontinuity handling, and renderer capability fallback. Begin with conservative density and fixed ray-step limits.
4. **Settings and graph.** Add the tab, setting registry/migration, live/manual source state, accessible phase graph, and help provenance. Bind graph to pure model functions used by runtime.
5. **Visual calibration.** Compare with reference aircraft/maneuvers and tune Gameplay presentation separately from Realistic thresholds. Preserve documented biases.
6. **Performance admission.** Profile on the reference phone/tablet, integrated GPU and desktop; tune caps and pixel budget; retain paired baseline results.
7. **Release gate.** Verify settings migration, UI screenshots, model and lifecycle tests, cross-backend shader behavior, rebasing and manual flight scenarios.

Do not begin with an aircraft-specific high-dimensional lookup. If the reduced pressure model cannot reproduce a known photographed flow pattern, add validation evidence and improve that aircraft's compact profile or derive a low-resolution model offline. Any larger table must demonstrate a visual gain that cannot be reached with the bounded profile and show its memory, cache, interpolation, load-time and invalidation costs.

## Open implementation decisions

These are implementation questions to resolve through the first model and paired measurements, not reasons to delay the physical-model work:

- Whether the shared saturation helper uses direct equations or a small lookup on the target mobile CPU/GPU.
- Whether the generic 3D density shape needs a small number of aircraft-class variants, based on visual validation and the fixed fill-cost budget.
- Whether trail history remains CPU-owned Float64 with subrange Float32 scene uploads or uses a different rebase-safe renderer representation.
- Which live atmosphere contract supplies humidity and wind, and whether manual weather belongs in the shared Weather tab state or a condensation-local override.
- The conservative generic profile for aircraft with incomplete aerodynamic metadata.
- Reference device definitions and final frame-time tolerance after initial measurement.

## References

- Campbell, J. F. and Chambers, J. R. *Patterns in the Sky: Natural Visualization of Aircraft Flow Fields*, NASA SP-514, 1994. [NASA Technical Reports Server](https://ntrs.nasa.gov/citations/19950024579)
- *A Water Tunnel Flow Visualization Study of the Vortex Flow Structures on the F/A-18 Aircraft*. [NASA Technical Reports Server](https://ntrs.nasa.gov/citations/19910017812)
- Schumann, U. “On Conditions for Contrail Formation from Aircraft Exhausts,” *Meteorologische Zeitschrift*, 1996. [DLR copy](https://elib.dlr.de/32128/1/mz-96.pdf)
- Gierens et al. “Aerodynamic Contrails: Phenomenology and Flow Physics,” *Journal of the Atmospheric Sciences*, 2009. [DOI](https://doi.org/10.1175/2008JAS2767.1)
- Kärcher et al. “Aerodynamic Contrails: Microphysics and Optical Properties,” *Journal of the Atmospheric Sciences*, 2009. [DOI](https://doi.org/10.1175/2008JAS2768.1)
- Murphy, D. M. and Koop, T. “Review of the vapour pressures of ice and supercooled water for atmospheric applications,” *Quarterly Journal of the Royal Meteorological Society*, 2005. [DOI](https://doi.org/10.1256/qj.04.94)
- 0SFS engine smoke renderer, useful bounded-pool and floating-origin precedent. [Source](https://github.com/0SFS/exhaust/blob/main/src/createEngineSmoke.ts)
- 0SFS flight tab and parameter registry, the expected settings integration points. [Flight control panel](https://github.com/0SFS/fly/blob/main/src/flight/hud/FlightControlPanel.tsx) · [Flight parameter registry](https://github.com/0SFS/fly/blob/main/src/flight/settings/flightParameters.ts)
