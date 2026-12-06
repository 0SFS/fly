import type { FlightState } from "@0sfs/ground-contact/flightState";
import type {
  LocalAccelerationReading,
  VerticalAccelerationTelemetry,
} from "@0sfs/g-forces/localAcceleration";

export type { LocalAccelerationReading, VerticalAccelerationTelemetry };

/** Schema version for the local fixed-step controller and step-token contract. */
export const CONTROLLER_CONTRACT_VERSION = 1 as const;

/** Where a hard ground impact stopped the aircraft. */
export interface GroundImpact {
  /** How far its lowest contact was inside the floor, in metres. */
  depthMeters: number;
  /** The floor JSBSim was given, in metres above sea level. */
  floorMeters: number;
  /** That contact's property prefix, such as `contact/unit[4]/`; null for a model that reports none. */
  contact: string | null;
}

/** Which driver currently owns advancing the simulator plant. */
export type StepDriverId = "render-accumulator" | "external";

/**
 * Authoritative fixed-step identity owned by the simulator host.
 *
 * `generation` increments on every reset, model change, authority replacement,
 * or physics discontinuity. `step` counts accepted steps within that
 * generation (starting at 0), and `simTimeSec` is `step * dtSec`.
 */
export interface PhysicsStepToken {
  readonly version: typeof CONTROLLER_CONTRACT_VERSION;
  readonly generation: number;
  readonly step: number;
  readonly simTimeSec: number;
  readonly dtSec: number;
}

export type StepHoldCause =
  | "paused"
  | "faulted"
  | "input-held";

export type StepDiscontinuityCause =
  | "reset"
  | "model-change"
  | "authority-change"
  | "input-reset"
  | "native-clock-discontinuity"
  | "fault-before-step"
  | "hard-ground-impact"
  | "fault-after-step"
  | "space-fault";

/** Return values accepted from a step's pre-step input callback. */
export type ApplyStepInputsResult = void | boolean | "reset" | "discontinuity";

export interface StepDiscontinuityEvent {
  readonly cause: StepDiscontinuityCause;
  readonly previousGeneration: number;
  readonly generation: number;
  /** Last valid coherent snapshot retained (or new valid post-reset state). */
  readonly snapshot: FlightState;
  readonly fault: string | null;
  readonly impact: GroundImpact | null;
  readonly details?: readonly string[];
}

export type PhysicsStepResult =
  | {
      readonly kind: "advanced";
      /** Post-step token after the accepted step (step = preStepToken.step + 1). */
      readonly token: PhysicsStepToken;
      /** Pre-step token that candidate controller evaluations targeted for this step. */
      readonly preStepToken: PhysicsStepToken;
      /** Coherent post-step snapshot (never interpolated). */
      readonly snapshot: FlightState;
      readonly domain: "atmosphere" | "space";
      /**
       * True when `applyInputs` returned `"reset"` (such as smooth terrain
       * refinement) and the caller allowed stepping to continue after snapping
       * display interpolation.
       */
      readonly inputResetApplied: boolean;
    }
  | {
      readonly kind: "held";
      readonly cause: StepHoldCause;
      readonly token: PhysicsStepToken;
      /** Last valid coherent snapshot (unchanged). */
      readonly snapshot: FlightState;
    }
  | {
      readonly kind: "discontinuity";
      readonly cause: StepDiscontinuityCause;
      readonly previousGeneration: number;
      /** New generation's initial token (step = 0, simTimeSec = 0). */
      readonly token: PhysicsStepToken;
      /** Last valid coherent snapshot retained on fault rollback, or new post-reset state. */
      readonly snapshot: FlightState;
      readonly fault: string | null;
      readonly impact: GroundImpact | null;
      readonly details?: readonly string[];
    };

/**
 * Read-only snapshot consumed by UI and render refresh.
 * Taking this snapshot never advances physics or evaluates a controller.
 */
export interface PhysicsUiSnapshot {
  readonly token: PhysicsStepToken;
  /** Latest coherent post-step state (never interpolated). */
  readonly state: FlightState;
  /** Display pose for rendering (equals `state` when held, paused, faulted, or externally driven). */
  readonly displayState: FlightState;
  /** Interpolation fraction in [0, 1] used to compute `displayState`. */
  readonly interpolationAlpha: number;
  readonly paused: boolean;
  readonly fault: string | null;
  readonly groundImpact: GroundImpact | null;
  readonly activeDriver: StepDriverId;
}

export type ControllerOutputMode = "pilot-setpoint" | "actuator-request";

export type SignalUnit =
  | "norm"
  | "rad"
  | "rad/s"
  | "m"
  | "m/s"
  | "m/s2"
  | "g"
  | "deg"
  | "s"
  | "bool";

export type SignalFrame =
  | "pilot-input"
  | "earth-ned"
  | "body-frd"
  | "aircraft-actuator"
  | "air-data";

export interface SignalPortDescriptor {
  readonly id: string;
  readonly unit: SignalUnit;
  readonly frame: SignalFrame;
  /** Explicit sign convention, e.g. "positive-right". */
  readonly sign: string;
  readonly required: boolean;
  readonly range?: readonly [min: number, max: number];
}

export interface ControllerSignalValue {
  readonly value: number;
  readonly unit: SignalUnit;
  readonly frame: SignalFrame;
  readonly sign: string;
}

export type ControllerSignalMap = Readonly<Record<string, ControllerSignalValue>>;

export type ControllerOutputMap = Readonly<Record<string, number>>;

/**
 * Canonical CG earth-relative acceleration signal ports derived from the same
 * accepted-step `LocalAccelerationReading` displayed in the G-forces tab.
 */
export const LOCAL_ACCELERATION_SIGNAL_PORTS: readonly SignalPortDescriptor[] = [
  {
    id: "accel.localVerticalG",
    unit: "g",
    frame: "earth-ned",
    sign: "positive-up",
    required: false,
  },
  {
    id: "accel.localHorizontalG",
    unit: "g",
    frame: "earth-ned",
    sign: "magnitude",
    required: false,
    range: [0, Number.POSITIVE_INFINITY],
  },
];

/**
 * Projects an accepted-step `LocalAccelerationReading` into controller signal
 * entries. Unavailable readings return an empty map so missing measurements are
 * represented by absence in `signals`, never as fabricated zeros.
 */
export function localAccelerationSignalsFromReading(
  reading: LocalAccelerationReading | null | undefined,
): ControllerSignalMap {
  if (!reading || !reading.available) return {};
  return {
    "accel.localVerticalG": {
      value: reading.sample.verticalG,
      unit: "g",
      frame: "earth-ned",
      sign: "positive-up",
    },
    "accel.localHorizontalG": {
      value: reading.sample.horizontalG,
      unit: "g",
      frame: "earth-ned",
      sign: "magnitude",
    },
  };
}

/**
 * Optional per-step controller telemetry attached to a candidate evaluation.
 * `verticalAcceleration` captures requested, feasible, and measured CG vertical
 * acceleration from the same accepted-step snapshot used by the G-forces display.
 */
export interface ControllerStepTelemetry {
  readonly verticalAcceleration?: VerticalAccelerationTelemetry;
}

/**
 * Versioned pre-step sample supplied to a local controller evaluator.
 * Optional or unavailable signals are represented by absence in `signals`,
 * never as a fabricated zero.
 */
export interface ControllerPreStepSample {
  readonly version: typeof CONTROLLER_CONTRACT_VERSION;
  readonly aircraftId: string;
  readonly profileId: string;
  readonly capabilities: readonly string[];
  readonly token: PhysicsStepToken;
  readonly generation: number;
  readonly step: number;
  readonly simTimeSec: number;
  readonly dtSec: number;
  readonly signals: ControllerSignalMap;
}

/**
 * Candidate evaluation result returned by a controller without mutating prior
 * committed state. The host validates outputs and commits `nextState` only when
 * the matching physics step is accepted.
 */
export interface ControllerCandidateResult<TState = Readonly<Record<string, number>>> {
  readonly version: typeof CONTROLLER_CONTRACT_VERSION;
  readonly outputMode: ControllerOutputMode;
  readonly targetProfileId: string;
  readonly token: PhysicsStepToken;
  readonly generation: number;
  readonly step: number;
  readonly simTimeSec: number;
  readonly dtSec: number;
  readonly outputs: ControllerOutputMap;
  readonly nextState: TState;
  readonly telemetry?: ControllerStepTelemetry;
}

export function createStepToken(generation: number, step: number, dtSec: number): PhysicsStepToken {
  return {
    version: CONTROLLER_CONTRACT_VERSION,
    generation,
    step,
    simTimeSec: step * dtSec,
    dtSec,
  };
}

export function stepTokensEqual(a: PhysicsStepToken, b: PhysicsStepToken): boolean {
  return a.version === b.version
    && a.generation === b.generation
    && a.step === b.step
    && a.dtSec === b.dtSec
    && Math.abs(a.simTimeSec - b.simTimeSec) <= 1e-12;
}

export type CandidateValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/**
 * Validates that a controller candidate matches the expected pre-step token
 * and supplies complete, finite, in-range outputs for every declared port.
 */
export function validateControllerCandidate<TState>(
  candidate: ControllerCandidateResult<TState>,
  expectedToken: PhysicsStepToken,
  outputPorts: readonly SignalPortDescriptor[],
): CandidateValidationResult {
  if (candidate.version !== CONTROLLER_CONTRACT_VERSION) {
    return { ok: false, reason: `Unsupported candidate version ${String(candidate.version)}.` };
  }
  if (
    candidate.generation !== candidate.token.generation
    || candidate.step !== candidate.token.step
    || candidate.dtSec !== candidate.token.dtSec
    || Math.abs(candidate.simTimeSec - candidate.token.simTimeSec) > 1e-12
  ) {
    return { ok: false, reason: "Candidate top-level timing fields disagree with candidate.token." };
  }
  if (!stepTokensEqual(candidate.token, expectedToken)) {
    return {
      ok: false,
      reason: `Stale or mismatched candidate token (got gen=${candidate.token.generation} step=${candidate.token.step}, expected gen=${expectedToken.generation} step=${expectedToken.step}).`,
    };
  }
  for (const port of outputPorts) {
    const hasKey = Object.prototype.hasOwnProperty.call(candidate.outputs, port.id);
    if (!hasKey) {
      if (port.required) {
        return { ok: false, reason: `Missing required controller output "${port.id}".` };
      }
      continue;
    }
    const value = candidate.outputs[port.id];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { ok: false, reason: `Non-finite controller output "${port.id}": ${String(value)}.` };
    }
    if (port.range && (value < port.range[0] || value > port.range[1])) {
      return {
        ok: false,
        reason: `Controller output "${port.id}"=${value} is outside [${port.range[0]}, ${port.range[1]}].`,
      };
    }
  }
  return { ok: true };
}
