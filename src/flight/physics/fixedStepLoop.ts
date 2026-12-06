import type { JSBSimSdk } from "@felipegalind0/jsbsim";
import type { FlightState } from "@0sfs/ground-contact/flightState";

import {
  createAcceptedStepHost,
  HARD_GROUND_IMPACT_FAULT,
  type AcceptedStepCallback,
  type AcceptedStepHost,
  type AcceptedStepOptions,
  type SingleStepOptions,
} from "./acceptedStepHost";
import { maxCatchUpSteps, physicsStepSeconds, type PhysicsHz } from "./physicsRate";
import type {
  ApplyStepInputsResult,
  GroundImpact,
  PhysicsStepResult,
  PhysicsStepToken,
  PhysicsUiSnapshot,
  StepDiscontinuityCause,
  StepDiscontinuityEvent,
  StepDriverId,
} from "./stepContract";

export { HARD_GROUND_IMPACT_FAULT, createAcceptedStepHost };
export type {
  AcceptedStepCallback,
  AcceptedStepHost,
  AcceptedStepOptions,
  ApplyStepInputsResult,
  GroundImpact,
  PhysicsStepResult,
  PhysicsStepToken,
  PhysicsUiSnapshot,
  SingleStepOptions,
  StepDiscontinuityCause,
  StepDiscontinuityEvent,
  StepDriverId,
};

export type FixedStepPhysicsOptions = AcceptedStepOptions;

/**
 * Where the frame time the loop received while running went. Only accepted
 * steps reach consumers as simulated time; discarded time never does.
 * receivedSeconds = simulatedSeconds + discardedSeconds + pendingSeconds.
 */
export interface PhysicsTimeAccounting {
  physicsHz: PhysicsHz;
  dtSeconds: number;
  /** Most steps one update takes: the 50 ms catch-up horizon in whole steps. */
  maxStepsPerUpdate: number;
  /** Frame time offered to the loop while it was running (not paused or faulted). */
  receivedSeconds: number;
  /** Native steps the loop accepted and passed to onStep. */
  acceptedSteps: number;
  /** acceptedSteps × dtSeconds. */
  simulatedSeconds: number;
  /** Received time that will never be simulated, for any reason below. */
  discardedSeconds: number;
  /** Of that, the backlog beyond maxStepsPerUpdate steps: the simulation fell behind real time. */
  catchUpDiscardedSeconds: number;
  /** Received time not yet simulated, under one step; it shifts the display's interpolation. */
  pendingSeconds: number;
}

export interface FixedStepPhysicsLoop {
  readonly physicsHz: PhysicsHz;
  /** One accepted step, in seconds: 1 / physicsHz. */
  readonly dtSeconds: number;
  /** The underlying shared single-step host used by both the accumulator and external drivers. */
  readonly host: AcceptedStepHost;
  update(renderDt: number, applyInputs: () => ApplyStepInputsResult): FlightState;
  /** Executes one accepted-step operation through the shared host. */
  step(applyInputs: () => ApplyStepInputsResult, options?: SingleStepOptions): PhysicsStepResult;
  setPaused(paused: boolean): void;
  reset(cause?: StepDiscontinuityCause): void;
  advanceGeneration(cause: "model-change" | "authority-change" | "reset"): StepDiscontinuityEvent;
  getToken(): PhysicsStepToken;
  getActiveDriver(): StepDriverId;
  setActiveDriver(
    driver: StepDriverId,
    options?: { bumpGeneration?: boolean; cause?: "authority-change" | "reset" },
  ): void;
  onDiscontinuity(listener: (event: StepDiscontinuityEvent) => void): () => void;
  getLatestState(): FlightState | null;
  /** Read-only UI/render snapshot; never advances physics or evaluates controllers. */
  getUiSnapshot(): PhysicsUiSnapshot;
  getFault(): string | null;
  /** The impact behind a `HARD_GROUND_IMPACT_FAULT`, until reset. */
  getGroundImpact(): GroundImpact | null;
  getTimeAccounting(): PhysicsTimeAccounting;
}

export function createFixedStepPhysicsLoop(
  sdk: JSBSimSdk,
  /** Once per accepted native step, with that step's simulated duration and token. Faulted or refused steps never call it. */
  onStep: AcceptedStepCallback | undefined,
  options: FixedStepPhysicsOptions,
): FixedStepPhysicsLoop {
  const physicsHz = options.physicsHz;
  const dt = physicsStepSeconds(physicsHz);
  const maxSteps = maxCatchUpSteps(physicsHz);
  // A whole number of steps, so the cap never leaves a sliver to interpolate.
  const maxBacklogSeconds = maxSteps * dt;
  const host = createAcceptedStepHost(sdk, onStep, options);

  let accumulator = 0;
  let receivedSeconds = 0;
  let discardedSeconds = 0;
  let catchUpDiscardedSeconds = 0;

  // Pending time that will now never be simulated: a refused step, a fault, a pause, a reset, or driver handoff.
  const discardBacklog = (): void => {
    discardedSeconds += accumulator;
    accumulator = 0;
  };

  return {
    physicsHz,
    dtSeconds: dt,
    host,
    update(renderDt: number, applyInputs: () => ApplyStepInputsResult): FlightState {
      // When an external driver owns the plant, render refresh consumes the
      // last valid display snapshot without advancing physics or accumulating backlog.
      if (host.getActiveDriver() !== "render-accumulator") {
        return host.getDisplayState(0);
      }
      if (host.isPaused() || host.getFault()) {
        return host.getDisplayState(0);
      }

      // The backlog cap (at most 66.7 ms) also bounds a long frame, such as
      // the first after a hidden tab: its excess is counted, not simulated.
      const frameDt = Number.isFinite(renderDt) ? Math.max(renderDt, 0) : 0;
      receivedSeconds += frameDt;
      const offered = accumulator + frameDt;
      accumulator = Math.min(offered, maxBacklogSeconds);
      if (offered > accumulator) {
        catchUpDiscardedSeconds += offered - accumulator;
        discardedSeconds += offered - accumulator;
      }

      while (accumulator >= dt) {
        const result = host.step(applyInputs, {
          driver: "render-accumulator",
          inputResetPolicy: "snap-and-continue",
        });
        if (result.kind !== "advanced") {
          discardBacklog();
          break;
        }
        accumulator -= dt;
      }

      return host.getDisplayState(accumulator / dt);
    },
    step(applyInputs: () => ApplyStepInputsResult, stepOptions?: SingleStepOptions): PhysicsStepResult {
      return host.step(applyInputs, stepOptions);
    },
    setPaused(value: boolean): void {
      if (value === host.isPaused()) return;
      host.setPaused(value);
      if (value) discardBacklog();
    },
    reset(cause: StepDiscontinuityCause = "reset"): void {
      host.reset(cause);
      discardBacklog();
    },
    advanceGeneration(cause: "model-change" | "authority-change" | "reset"): StepDiscontinuityEvent {
      discardBacklog();
      return host.advanceGeneration(cause);
    },
    getToken: () => host.getToken(),
    getActiveDriver: () => host.getActiveDriver(),
    setActiveDriver(driver, driverOptions): void {
      discardBacklog();
      host.setActiveDriver(driver, driverOptions);
    },
    onDiscontinuity: listener => host.onDiscontinuity(listener),
    getLatestState: () => host.getLatestState(),
    getUiSnapshot: () => host.getUiSnapshot(host.getActiveDriver() === "render-accumulator" ? accumulator / dt : 0),
    getFault: () => host.getFault(),
    getGroundImpact: () => host.getGroundImpact(),
    getTimeAccounting: () => {
      const acceptedSteps = host.getAcceptedSteps();
      return {
        physicsHz,
        dtSeconds: dt,
        maxStepsPerUpdate: maxSteps,
        receivedSeconds,
        acceptedSteps,
        simulatedSeconds: acceptedSteps * dt,
        discardedSeconds,
        catchUpDiscardedSeconds,
        pendingSeconds: accumulator,
      };
    },
  };
}
