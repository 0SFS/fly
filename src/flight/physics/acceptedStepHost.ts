import type { JSBSimSdk } from "@felipegalind0/jsbsim";
import { readFlightState } from "@0sfs/ground-contact/ecefBridge";
import { interpolateFlightState, type FlightState } from "@0sfs/ground-contact/flightState";
import { flightLog } from "@0sfs/logging/flightLog";
import { readContactDiagnostics } from "@0sfs/ground-contact/contactDiagnostics";
import { groundContactClearanceMeters, groundContactUnits, lowestGroundContact } from "@0sfs/ground-contact/groundContactClearance";
import {
  createSimulationRecorder, invalidFlightStateReasons, restoreSimulation,
} from "@0sfs/ground-contact/safeFlightState";

import { physicsStepSeconds, type PhysicsHz } from "./physicsRate";
import {
  createStepToken,
  type ApplyStepInputsResult,
  type GroundImpact,
  type PhysicsStepResult,
  type PhysicsStepToken,
  type PhysicsUiSnapshot,
  type StepDiscontinuityCause,
  type StepDiscontinuityEvent,
  type StepDriverId,
} from "./stepContract";

// Beyond normal suspension compression, this is a hard impact. Feeding deep
// penetration into an unbounded spring turns a cliff into a launch pad.
const MAX_GROUND_PENETRATION_METERS = 0.5;
/** Ground-track distance one coast step may move before the loop calls it a fault. */
const MAX_SPACE_STEP_METERS = 5_000;
const METERS_PER_FOOT = 0.3048;

/** The fault raised instead of loading the gear springs with a deep penetration. */
export const HARD_GROUND_IMPACT_FAULT = "Hard ground impact. Reposition the aircraft to recover.";

export type AcceptedStepCallback = (
  state: FlightState,
  dtSeconds: number,
  token: PhysicsStepToken,
) => void;

export type InputResetPolicy = "discontinuity" | "snap-and-continue";

export interface AcceptedStepOptions {
  /**
   * Steps per simulated second. The native model must already step
   * `1 / physicsHz` (bootstrapAircraft sets it); the host checks.
   */
  physicsHz: PhysicsHz;
  /** Which driver initially owns advancing the plant. Default: `"render-accumulator"`. */
  initialDriver?: StepDriverId;
  /** Deliberate arcade mode; numerical/absolute flight-state guards still apply. */
  getArcadeGroundLaunches?: () => boolean;
  /** Fallback contact clearance for custom flight plants without JSBSim gear units. */
  groundClearanceFallbackMeters?: (rollRad: number, pitchRad: number) => number;
  /** True when this state is coasting in the opt-in space domain instead of the atmosphere. */
  spaceOwns?: (state: FlightState) => boolean;
  /** Replaces `sdk.run()` for one step. Null is a fault while `spaceOwns` is true. */
  spaceStep?: (state: FlightState, dtSeconds: number) => FlightState | null;
  /** Envelope for a coasted state. The atmospheric 100 km cap does not apply. */
  spaceReasons?: (state: FlightState) => readonly string[];
  /**
   * Detect unexpected jumps or rewinds in `sdk.getSimTime()` between accepted
   * atmospheric steps and report them as a `"native-clock-discontinuity"`.
   * Default: `true`.
   */
  detectNativeClockDiscontinuity?: boolean;
}

export interface SingleStepOptions {
  /**
   * Caller's driver identity. If supplied and different from `getActiveDriver()`,
   * `step()` throws so two drivers cannot concurrently advance the plant.
   */
  driver?: StepDriverId;
  /**
   * How to treat `applyInputs()` returning `"reset"`.
   * - `"discontinuity"` (default): bump generation, snap display state, skip
   *   `sdk.run()`, and return `{ kind: "discontinuity", cause: "input-reset" }`.
   * - `"snap-and-continue"`: snap interpolation (`prevState = currState = before`)
   *   and advance the step (used by the render accumulator for smooth terrain
   *   refinement). Returning `"discontinuity"` always takes the discontinuity path.
   */
  inputResetPolicy?: InputResetPolicy;
}

export interface AcceptedStepHost {
  readonly physicsHz: PhysicsHz;
  /** One accepted step, in seconds: 1 / physicsHz. */
  readonly dtSeconds: number;
  /** Executes one shared fixed-step physics operation. */
  step(applyInputs: () => ApplyStepInputsResult, options?: SingleStepOptions): PhysicsStepResult;
  setPaused(paused: boolean): void;
  isPaused(): boolean;
  /**
   * Validates the current simulator state, clears faults, snaps display state,
   * increments generation, resets the generation step counter to 0, and emits a
   * discontinuity event.
   */
  reset(cause?: StepDiscontinuityCause): StepDiscontinuityEvent;
  /**
   * Advances generation and resets the generation step counter on model change
   * or authority replacement without requiring a fault.
   */
  advanceGeneration(cause: "model-change" | "authority-change" | "reset"): StepDiscontinuityEvent;
  getToken(): PhysicsStepToken;
  getActiveDriver(): StepDriverId;
  setActiveDriver(
    driver: StepDriverId,
    options?: { bumpGeneration?: boolean; cause?: "authority-change" | "reset" },
  ): void;
  onDiscontinuity(listener: (event: StepDiscontinuityEvent) => void): () => void;
  getLatestState(): FlightState | null;
  /** Read-only display state for rendering; never advances physics or evaluates controllers. */
  getDisplayState(alpha?: number): FlightState;
  /** Read-only UI snapshot; never advances physics or evaluates controllers. */
  getUiSnapshot(alpha?: number): PhysicsUiSnapshot;
  getFault(): string | null;
  /** The impact behind a `HARD_GROUND_IMPACT_FAULT`, until reset. */
  getGroundImpact(): GroundImpact | null;
  /** Cumulative accepted steps across this host's lifetime. */
  getAcceptedSteps(): number;
  /** Snaps interpolation history to the latest coherent state. */
  snapInterpolation(): void;
}

function writeCoastedFlight(sdk: JSBSimSdk, state: FlightState): void {
  if (typeof sdk.setPropertyValue !== "function") return;
  sdk.setPropertyValue("position/lat-geod-deg", state.latDeg);
  sdk.setPropertyValue("position/long-gc-deg", state.lonDeg);
  sdk.setPropertyValue("position/h-sl-ft", state.altMeters / METERS_PER_FOOT);
  sdk.setPropertyValue("velocities/v-north-fps", state.northVelocityFps);
  sdk.setPropertyValue("velocities/v-east-fps", state.eastVelocityFps);
  sdk.setPropertyValue("velocities/v-down-fps", -state.verticalSpeedFps);
  sdk.setPropertyValue("velocities/vc-kts", state.airspeedKts);
}

/** Hands a coast that has fallen back into the atmosphere to JSBSim. */
function adoptCoastedFlight(sdk: JSBSimSdk, state: FlightState): void {
  writeCoastedFlight(sdk, state);
  if (typeof sdk.setPropertyValue !== "function" || typeof sdk.resetToInitialConditions !== "function") return;
  const horizontal = Math.hypot(state.northVelocityFps, state.eastVelocityFps);
  sdk.setPropertyValue("ic/lat-geod-deg", state.latDeg);
  sdk.setPropertyValue("ic/long-gc-deg", state.lonDeg);
  sdk.setPropertyValue("ic/h-sl-ft", state.altMeters / METERS_PER_FOOT);
  sdk.setPropertyValue("ic/psi-true-deg", state.headingRad * 180 / Math.PI);
  sdk.setPropertyValue("ic/theta-deg", state.pitchRad * 180 / Math.PI);
  sdk.setPropertyValue("ic/phi-deg", state.rollRad * 180 / Math.PI);
  sdk.setPropertyValue("ic/vc-kts", state.airspeedKts);
  sdk.setPropertyValue("ic/gamma-deg", Math.atan2(state.verticalSpeedFps, horizontal) * 180 / Math.PI);
  sdk.resetToInitialConditions(2);
}

/** The native model's step must be the host's: a 60 Hz label never hides a 120 Hz native loop. */
export function assertNativeStep(sdk: JSBSimSdk, physicsHz: PhysicsHz, dtSeconds: number): void {
  const getDeltaT = (sdk as { getDeltaT?: () => number }).getDeltaT;
  if (typeof getDeltaT !== "function") return;
  const native = getDeltaT.call(sdk);
  if (Math.abs(native - dtSeconds) > 1e-12) {
    throw new Error(`The native model steps ${native} s, not the ${physicsHz} Hz loop's ${dtSeconds} s.`);
  }
}

function readNativeSimTime(sdk: JSBSimSdk): number | null {
  const getSimTime = (sdk as { getSimTime?: () => number }).getSimTime;
  if (typeof getSimTime !== "function") return null;
  const value = getSimTime.call(sdk);
  return Number.isFinite(value) ? value : null;
}

export function createAcceptedStepHost(
  sdk: JSBSimSdk,
  /** Once per accepted step, with that step's simulated duration and post-step token. Faulted, held, or discontinuity steps never call it. */
  onStep: AcceptedStepCallback | undefined,
  options: AcceptedStepOptions,
): AcceptedStepHost {
  const physicsHz = options.physicsHz;
  const dt = physicsStepSeconds(physicsHz);
  const detectClockJump = options.detectNativeClockDiscontinuity !== false;
  assertNativeStep(sdk, physicsHz, dt);

  let activeDriver: StepDriverId = options.initialDriver ?? "render-accumulator";
  let prevState: FlightState | null = null;
  let currState: FlightState | null = null;
  let paused = false;
  let fault: string | null = null;
  let impact: GroundImpact | null = null;
  let acceptedSteps = 0;
  let generation = 1;
  let generationStep = 0;
  let expectedNativeSimTime = readNativeSimTime(sdk);
  const discontinuityListeners = new Set<(event: StepDiscontinuityEvent) => void>();

  // The state before each step, for undoing one that faults. Normal steps only
  // copy numbers into an array; the snapshot is built when a guard trips.
  const recorder = createSimulationRecorder(sdk);

  const currentToken = (): PhysicsStepToken => createStepToken(generation, generationStep, dt);

  const coherentSnapshot = (): FlightState => currState ?? readFlightState(sdk);

  const emitDiscontinuity = (
    cause: StepDiscontinuityCause,
    snapshot: FlightState,
    details?: readonly string[],
  ): StepDiscontinuityEvent => {
    const previousGeneration = generation;
    generation += 1;
    generationStep = 0;
    const event: StepDiscontinuityEvent = {
      cause,
      previousGeneration,
      generation,
      snapshot,
      fault,
      impact,
      ...(details && details.length > 0 ? { details } : {}),
    };
    for (const listener of discontinuityListeners) listener(event);
    return event;
  };

  const toDiscontinuityResult = (event: StepDiscontinuityEvent): PhysicsStepResult => ({
    kind: "discontinuity",
    cause: event.cause,
    previousGeneration: event.previousGeneration,
    token: currentToken(),
    snapshot: event.snapshot,
    fault: event.fault,
    impact: event.impact,
    ...(event.details ? { details: event.details } : {}),
  });

  const getDisplayState = (alpha = 0): FlightState => {
    if (!currState) return readFlightState(sdk);
    if (prevState === currState || alpha <= 0) return currState;
    return interpolateFlightState(prevState, currState, alpha);
  };

  return {
    physicsHz,
    dtSeconds: dt,
    step(applyInputs: () => ApplyStepInputsResult, stepOptions: SingleStepOptions = {}): PhysicsStepResult {
      if (stepOptions.driver && stepOptions.driver !== activeDriver) {
        throw new Error(
          `Cannot advance physics from driver "${stepOptions.driver}" while "${activeDriver}" owns the plant.`,
        );
      }
      if (paused) {
        return { kind: "held", cause: "paused", token: currentToken(), snapshot: coherentSnapshot() };
      }
      if (fault) {
        return { kind: "held", cause: "faulted", token: currentToken(), snapshot: coherentSnapshot() };
      }

      const inputResetPolicy: InputResetPolicy = stepOptions.inputResetPolicy ?? "discontinuity";
      const result = applyInputs();
      if (result === false) {
        if (currState) prevState = currState;
        return { kind: "held", cause: "input-held", token: currentToken(), snapshot: coherentSnapshot() };
      }

      const before = readFlightState(sdk);

      if (result === "discontinuity" || (result === "reset" && inputResetPolicy === "discontinuity")) {
        const beforeValid = options.spaceOwns?.(before)
          ? (options.spaceReasons?.(before)?.length ?? 0) === 0
          : invalidFlightStateReasons(before).length === 0;
        const snapshot = beforeValid ? before : (currState ?? before);
        if (beforeValid) prevState = currState = before;
        expectedNativeSimTime = readNativeSimTime(sdk);
        return toDiscontinuityResult(emitDiscontinuity("input-reset", snapshot));
      }

      const inputResetApplied = result === "reset";
      const preStepToken = currentToken();

      const owns = options.spaceOwns;
      const spaceStep = options.spaceStep;
      if (owns?.(before)) {
        const coasted = spaceStep?.(before, dt) ?? null;
        if (!coasted) {
          fault = "Space flight stopped. Reposition the aircraft to reset the simulation.";
          const snapshot = currState ?? before;
          prevState = currState = snapshot;
          return toDiscontinuityResult(emitDiscontinuity("space-fault", snapshot, ["spaceStep returned null"]));
        }
        const reasons = [...(options.spaceReasons?.(coasted) ?? [])];
        const deltaLon = ((coasted.lonDeg - before.lonDeg + 540) % 360) - 180;
        const distance = Math.hypot((coasted.latDeg - before.latDeg) * 111320,
          deltaLon * Math.cos(before.latDeg * Math.PI / 180) * 111320, coasted.altMeters - before.altMeters);
        if (distance > MAX_SPACE_STEP_METERS) reasons.push(`moved ${distance.toFixed(1)} m in one ${physicsHz} Hz step (limit ${MAX_SPACE_STEP_METERS})`);
        if (reasons.length > 0) {
          fault = "Space flight stopped. Reposition the aircraft to reset the simulation.";
          flightLog.error("physics", "Faulted during a space step", { failed: reasons, before, after: coasted });
          const snapshot = currState ?? before;
          prevState = currState = snapshot;
          return toDiscontinuityResult(emitDiscontinuity("space-fault", snapshot, reasons));
        }
        if (owns(coasted)) writeCoastedFlight(sdk, coasted);
        else adoptCoastedFlight(sdk, coasted);
        expectedNativeSimTime = readNativeSimTime(sdk);
        prevState = inputResetApplied ? coasted : (currState ?? before);
        currState = coasted;
        acceptedSteps += 1;
        generationStep += 1;
        const postStepToken = currentToken();
        onStep?.(currState, dt, postStepToken);
        return {
          kind: "advanced",
          token: postStepToken,
          preStepToken,
          snapshot: currState,
          domain: "space",
          inputResetApplied,
        };
      }

      if (detectClockJump && !inputResetApplied && expectedNativeSimTime !== null) {
        const currentNativeTime = readNativeSimTime(sdk);
        const tolerance = Math.max(1e-6, dt * 0.25);
        if (currentNativeTime === null || Math.abs(currentNativeTime - expectedNativeSimTime) > tolerance) {
          const previousExpected = expectedNativeSimTime;
          expectedNativeSimTime = currentNativeTime;
          const beforeValid = invalidFlightStateReasons(before).length === 0;
          const snapshot = beforeValid ? before : (currState ?? before);
          if (beforeValid) prevState = currState = before;
          const detail = `native sim-time jumped from ${previousExpected} to ${currentNativeTime === null ? "non-finite" : String(currentNativeTime)}`;
          return toDiscontinuityResult(emitDiscontinuity("native-clock-discontinuity", snapshot, [detail]));
        }
      }

      const beforeReasons = invalidFlightStateReasons(before);
      if (beforeReasons.length > 0) {
        fault = "Invalid flight state. Reposition the aircraft to reset the simulation.";
        flightLog.error("physics", "Faulted before stepping: state is outside the envelope", {
          failed: beforeReasons, state: before,
        });
        const snapshot = currState ?? before;
        return toDiscontinuityResult(emitDiscontinuity("fault-before-step", snapshot, beforeReasons));
      }

      const terrainMeters = sdk.getPropertyValue("position/terrain-elevation-asl-ft") * METERS_PER_FOOT;
      const hasNativeContacts = groundContactUnits(sdk).length > 0;
      const measuredClearance = groundContactClearanceMeters(sdk, before.rollRad, before.pitchRad);
      const fallbackClearance = hasNativeContacts ? 0 : options.groundClearanceFallbackMeters?.(before.rollRad, before.pitchRad) ?? 0;
      const clearanceMeters = hasNativeContacts ? measuredClearance : Math.max(0, fallbackClearance);
      const groundPenetration = terrainMeters + clearanceMeters - before.altMeters;
      if (!options.getArcadeGroundLaunches?.() && groundPenetration > MAX_GROUND_PENETRATION_METERS) {
        fault = HARD_GROUND_IMPACT_FAULT;
        impact = {
          depthMeters: groundPenetration, floorMeters: terrainMeters,
          contact: lowestGroundContact(sdk, before.rollRad, before.pitchRad)?.prefix ?? null,
        };
        flightLog.error("physics", "Stopped a deep ground impact before loading the gear springs", {
          penetrationMeters: Number(groundPenetration.toFixed(3)), contact: impact.contact,
          terrainMeters, state: before,
        });
        prevState = currState = before;
        return toDiscontinuityResult(emitDiscontinuity("hard-ground-impact", before, [HARD_GROUND_IMPACT_FAULT]));
      }

      currState ??= before;
      if (inputResetApplied) prevState = currState = before;

      const restorable = typeof sdk.resetToInitialConditions === "function";
      if (restorable) recorder.record();
      const success = sdk.run();
      const candidate = readFlightState(sdk);
      const deltaLon = ((candidate.lonDeg - before.lonDeg + 540) % 360) - 180;
      const distance = Math.hypot((candidate.latDeg - before.latDeg) * 111320,
        deltaLon * Math.cos(before.latDeg * Math.PI / 180) * 111320, candidate.altMeters - before.altMeters);
      const airspeedJump = Math.abs(candidate.airspeedKts - before.airspeedKts);
      const candidateReasons = invalidFlightStateReasons(candidate);

      // Report which guard tripped, not merely that one did: "moved 4 km in
      // one 60 Hz step" and "airspeed is NaN" call for different fixes.
      const tripped: string[] = [];
      if (!success) tripped.push("JSBSim run() returned false");
      if (candidateReasons.length > 0) tripped.push(...candidateReasons);
      if (distance > 100) tripped.push(`moved ${distance.toFixed(1)} m in one ${physicsHz} Hz step (limit 100)`);
      if (airspeedJump > 200) tripped.push(`airspeed jumped ${airspeedJump.toFixed(1)} kt in one step (limit 200)`);

      if (tripped.length > 0) {
        // Read the contact state before restoring: the restore rewinds the
        // terrain elevation and gear compression that explain the fault.
        const contact = readContactDiagnostics(sdk, before.altMeters, candidate.altMeters);
        // The on-screen notice shows these reasons, and this is the one line
        // that separates a gear-spring launch from an aerodynamic
        // divergence, so it belongs there and not only in the console.
        if (contact.aglBeforeMeters < -1) {
          tripped.push(`gear was ${(-contact.aglBeforeMeters).toFixed(0)} m under the terrain JSBSim was given (${contact.terrainElevationMeters.toFixed(0)} m)`);
        }
        let restored: string | null = null;
        if (restorable) {
          try { restoreSimulation(sdk, recorder.snapshot()); }
          catch (error) { restored = error instanceof Error ? error.message : String(error); }
        }
        expectedNativeSimTime = readNativeSimTime(sdk);
        prevState = currState = before;
        fault = "Physics stopped after an unstable contact. Reposition the aircraft to reset the simulation.";
        flightLog.error("physics", "Faulted after stepping", {
          failed: tripped,
          stepMeters: Number(distance.toFixed(2)),
          airspeedJumpKts: Number(airspeedJump.toFixed(2)),
          before, after: candidate, contact,
          ...(restored ? { restoreFailed: restored } : {}),
        });
        return toDiscontinuityResult(emitDiscontinuity("fault-after-step", before, tripped));
      }

      prevState = currState;
      currState = candidate;
      acceptedSteps += 1;
      generationStep += 1;
      expectedNativeSimTime = readNativeSimTime(sdk);
      const postStepToken = currentToken();
      onStep?.(currState, dt, postStepToken);
      return {
        kind: "advanced",
        token: postStepToken,
        preStepToken,
        snapshot: currState,
        domain: "atmosphere",
        inputResetApplied,
      };
    },

    setPaused(value: boolean): void {
      paused = value;
    },

    isPaused: () => paused,

    reset(cause: StepDiscontinuityCause = "reset"): StepDiscontinuityEvent {
      const state = readFlightState(sdk);
      const inSpace = options.spaceOwns?.(state) === true;
      const reasons = inSpace ? [...(options.spaceReasons?.(state) ?? [])] : invalidFlightStateReasons(state);
      if (reasons.length > 0) {
        flightLog.error("physics", "Cannot reset: the simulation is still outside the envelope", {
          failed: reasons, state,
        });
        throw new Error(`Cannot reset physics to an invalid state: ${reasons.join("; ")}`);
      }
      assertNativeStep(sdk, physicsHz, dt);
      if (fault) flightLog.info("physics", "Fault cleared; physics resuming", { clearedFault: fault });
      fault = null;
      impact = null;
      currState = state;
      prevState = currState;
      expectedNativeSimTime = readNativeSimTime(sdk);
      return emitDiscontinuity(cause, state);
    },

    advanceGeneration(cause: "model-change" | "authority-change" | "reset"): StepDiscontinuityEvent {
      const snapshot = coherentSnapshot();
      if (currState) prevState = currState;
      expectedNativeSimTime = readNativeSimTime(sdk);
      return emitDiscontinuity(cause, snapshot);
    },

    getToken: currentToken,
    getActiveDriver: () => activeDriver,

    setActiveDriver(
      driver: StepDriverId,
      driverOptions: { bumpGeneration?: boolean; cause?: "authority-change" | "reset" } = {},
    ): void {
      if (driver === activeDriver && !driverOptions.bumpGeneration) return;
      activeDriver = driver;
      if (currState) prevState = currState;
      if (driverOptions.bumpGeneration) {
        emitDiscontinuity(driverOptions.cause ?? "authority-change", coherentSnapshot());
      }
    },

    onDiscontinuity(listener: (event: StepDiscontinuityEvent) => void): () => void {
      discontinuityListeners.add(listener);
      return () => { discontinuityListeners.delete(listener); };
    },

    getLatestState: () => currState,
    getDisplayState,

    getUiSnapshot(alpha = 0): PhysicsUiSnapshot {
      const state = coherentSnapshot();
      const clampedAlpha = paused || fault || activeDriver === "external"
        ? 0
        : Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 0;
      const displayState = currState && prevState && prevState !== currState && clampedAlpha > 0
        ? interpolateFlightState(prevState, currState, clampedAlpha)
        : state;
      return {
        token: currentToken(),
        state,
        displayState,
        interpolationAlpha: clampedAlpha,
        paused,
        fault,
        groundImpact: impact,
        activeDriver,
      };
    },

    getFault: () => fault,
    getGroundImpact: () => impact,
    getAcceptedSteps: () => acceptedSteps,
    snapInterpolation(): void {
      if (currState) prevState = currState;
    },
  };
}
