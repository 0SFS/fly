import type { JSBSimSdk } from "@felipegalind0/jsbsim";
import type { FlightState } from "@0sfs/ground-contact/flightState";
import { describe, expect, it, vi } from "vitest";
import { createAcceptedStepHost } from "./acceptedStepHost";
import {
  C172_WING_LEVEL_INITIAL_STATE,
  C172_WING_LEVEL_OUTPUT_PORTS,
  C172_WING_LEVEL_PROFILE_ID,
  CONTROLLER_STEP_FIXTURE_V1,
  SITL_TRUTH_FIXTURE_V1,
  type WingLevelControllerState,
} from "./controllerStepFixture";
import { createControllerStepSession } from "./controllerStepSession";
import { createFixedStepPhysicsLoop } from "./fixedStepLoop";
import { physicsStepSeconds, type PhysicsHz } from "./physicsRate";
import {
  computeLocalAcceleration,
  createVerticalAccelerationTelemetry,
  unavailableLocalAcceleration,
} from "@0sfs/g-forces/localAcceleration";
import {
  CONTROLLER_CONTRACT_VERSION,
  LOCAL_ACCELERATION_SIGNAL_PORTS,
  localAccelerationSignalsFromReading,
  validateControllerCandidate,
  type ControllerPreStepSample,
  type PhysicsStepToken,
  type StepDiscontinuityEvent,
} from "./stepContract";

/**
 * Deterministic fake plant for testing the shared accepted-step host,
 * render accumulator, external single-step driver, and controller commit rules
 * independently of WASM.
 */
function createFakeRollPlant(physicsHz: PhysicsHz) {
  const dt = physicsStepSeconds(physicsHz);
  let simTime = 0;
  let latDeg = 34;
  let lonDeg = -118.3;
  let altMeters = 1000;
  let rollRad = 0.25;
  let rollRateRadS = 0.02;
  let aileronCmd = 0;
  let nextRunReturns = true;

  const props = new Map<string, number>();
  const syncProps = (): void => {
    props.set("simulation/sim-time-sec", simTime);
    props.set("position/lat-geod-deg", latDeg);
    props.set("position/long-gc-deg", lonDeg);
    props.set("position/h-sl-ft", altMeters / 0.3048);
    props.set("position/terrain-elevation-asl-ft", 0);
    props.set("attitude/phi-deg", rollRad * 180 / Math.PI);
    props.set("attitude/theta-deg", 0);
    props.set("attitude/psi-deg", 0);
    props.set("velocities/vc-kts", 90);
    props.set("velocities/v-north-fps", 150);
    props.set("velocities/v-east-fps", 0);
    props.set("velocities/v-down-fps", 0);
    props.set("velocities/p-rad_sec", rollRateRadS);
    props.set("fcs/throttle-cmd-norm", 0.6);
    props.set("fcs/aileron-cmd-norm", aileronCmd);
  };
  syncProps();

  const run = vi.fn(() => {
    if (!nextRunReturns) {
      nextRunReturns = true;
      return false;
    }
    const rollAccel = aileronCmd * 2.4 - rollRateRadS * 1.8;
    rollRateRadS += rollAccel * dt;
    rollRad += rollRateRadS * dt;
    latDeg += (150 * 0.3048 * dt) / 111320;
    simTime += dt;
    syncProps();
    return true;
  });

  const sdk = {
    run,
    getDeltaT: () => dt,
    getSimTime: () => simTime,
    getPropertyValue: (path: string) => props.get(path) ?? 0,
    setPropertyValue: (path: string, value: number) => {
      if (path === "fcs/aileron-cmd-norm") aileronCmd = value;
      if (path === "position/lat-geod-deg") latDeg = value;
      if (path === "position/long-gc-deg") lonDeg = value;
      if (path === "position/h-sl-ft") altMeters = value * 0.3048;
      props.set(path, value);
    },
  } as unknown as JSBSimSdk;

  return {
    sdk,
    run,
    setAileron: (cmd: number) => {
      aileronCmd = cmd;
      props.set("fcs/aileron-cmd-norm", cmd);
    },
    rewindClock: (newSimTime: number) => {
      simTime = newSimTime;
      syncProps();
    },
    failNextRun: () => {
      nextRunReturns = false;
    },
    setRoll: (nextRollRad: number, nextRateRadS = 0) => {
      rollRad = nextRollRad;
      rollRateRadS = nextRateRadS;
      syncProps();
    },
    getRoll: () => ({ rollRad, rollRateRadS, simTime, latDeg }),
    sampleForController: (token: PhysicsStepToken, pilotRoll: number): ControllerPreStepSample => ({
      version: CONTROLLER_CONTRACT_VERSION,
      aircraftId: "cessna-172",
      profileId: C172_WING_LEVEL_PROFILE_ID,
      capabilities: CONTROLLER_STEP_FIXTURE_V1.preStepSample.capabilities,
      token,
      generation: token.generation,
      step: token.step,
      simTimeSec: token.simTimeSec,
      dtSec: token.dtSec,
      signals: {
        "pilot.roll": { value: pilotRoll, unit: "norm", frame: "pilot-input", sign: "positive-right" },
        "attitude.bankRad": { value: rollRad, unit: "rad", frame: "earth-ned", sign: "positive-right" },
        "body.rollRateRadS": { value: rollRateRadS, unit: "rad/s", frame: "body-frd", sign: "positive-right" },
      },
    }),
  };
}

function makeFakeWingLevelController(initialGeneration = 1) {
  return createControllerStepSession<WingLevelControllerState>({
    outputMode: "actuator-request",
    targetProfileId: C172_WING_LEVEL_PROFILE_ID,
    outputPorts: C172_WING_LEVEL_OUTPUT_PORTS,
    initialGeneration,
    initialState: () => ({ ...C172_WING_LEVEL_INITIAL_STATE }),
    evaluate: (sample, state) => {
      const pilotRoll = sample.signals["pilot.roll"]!.value;
      const bankRad = sample.signals["attitude.bankRad"]!.value;
      const rollRateRadS = sample.signals["body.rollRateRadS"]!.value;
      const bankIntegralRadSec = Math.max(-0.5, Math.min(0.5, state.bankIntegralRadSec + bankRad * sample.dtSec));
      const rawAileron = pilotRoll - 1.0 * bankRad - 0.4 * rollRateRadS - 0.2 * bankIntegralRadSec;
      const clamped = Math.max(-1, Math.min(1, rawAileron));
      return {
        version: CONTROLLER_CONTRACT_VERSION,
        outputMode: "actuator-request",
        targetProfileId: C172_WING_LEVEL_PROFILE_ID,
        token: sample.token,
        generation: sample.generation,
        step: sample.step,
        simTimeSec: sample.simTimeSec,
        dtSec: sample.dtSec,
        outputs: { "actuator.aileron": clamped },
        nextState: {
          bankIntegralRadSec,
          previousBankRad: bankRad,
        },
      };
    },
  });
}

describe("versioned fixtures for L1 and A2", () => {
  it("validates CONTROLLER_STEP_FIXTURE_V1 right-bank -> left-aileron and stale-generation rejection", () => {
    const f = CONTROLLER_STEP_FIXTURE_V1;
    expect(f.version).toBe(1);
    expect(f.preStepSample.signals["attitude.bankRad"]!.value).toBeGreaterThan(0);
    expect(f.preStepSample.signals["pilot.roll"]!.value).toBe(0);
    expect(f.candidateResult.outputs["actuator.aileron"]!).toBeLessThan(0);

    expect(validateControllerCandidate(f.candidateResult, f.preStepSample.token, f.outputPorts)).toEqual({ ok: true });
    const staleCheck = validateControllerCandidate(f.staleGenerationCandidate, f.preStepSample.token, f.outputPorts);
    expect(staleCheck.ok).toBe(false);
  });

  it("matches SITL_TRUTH_FIXTURE_V1 LF-framed stationary initial wire payload", () => {
    const f = SITL_TRUTH_FIXTURE_V1;
    expect(f.version).toBe(1);
    expect(f.stationaryWireFrame.startsWith("\n")).toBe(true);
    expect(f.stationaryWireFrame.endsWith("\n")).toBe(true);
    expect(JSON.parse(f.stationaryWireFrame.trim())).toEqual(f.stationaryInitialTruth);
    expect(f.stationaryInitialTruth.imu.accel_body).toEqual([0, 0, -9.81]);
  });
});

describe("fake step consumer over shared accepted-step host", () => {
  it("produces identical trajectories and controller state under different render schedules and single-step driver", () => {
    const physicsHz: PhysicsHz = 60;
    const dt = physicsStepSeconds(physicsHz);
    const totalSteps = 120;
    // Command sequence indexed by accepted step: pilot roll pulse on steps 30..49.
    const pilotRollAtStep = (step: number): number => (step >= 30 && step < 50 ? 0.35 : 0);

    const runClosedLoop = (
      mode: "external-single-step" | "render-accumulator",
      frameSchedule: readonly number[],
    ) => {
      const plant = createFakeRollPlant(physicsHz);
      const controller = makeFakeWingLevelController(1);
      const acceptedTokens: PhysicsStepToken[] = [];
      let pendingPreToken: PhysicsStepToken | null = null;
      let gAccumulator = 0;

      const loop = createFixedStepPhysicsLoop(plant.sdk, (state, stepSeconds, token) => {
        acceptedTokens.push(token);
        gAccumulator += stepSeconds;
        expect(pendingPreToken).not.toBeNull();
        const commit = controller.commitIfAccepted({
          kind: "advanced",
          token,
          preStepToken: pendingPreToken!,
          snapshot: state,
          domain: "atmosphere",
          inputResetApplied: false,
        });
        expect(commit).toBe("committed");
        pendingPreToken = null;
      }, {
        physicsHz,
        initialDriver: mode === "external-single-step" ? "external" : "render-accumulator",
      });

      const apply = () => {
        const preToken = loop.getToken();
        if (preToken.step >= totalSteps) return false;
        const sample = plant.sampleForController(preToken, pilotRollAtStep(preToken.step));
        const evaluated = controller.evaluateForStep(sample);
        if (!evaluated.ok) return false;
        pendingPreToken = preToken;
        plant.setAileron(evaluated.candidate.outputs["actuator.aileron"]!);
        return true;
      };

      if (mode === "external-single-step") {
        while (loop.getToken().step < totalSteps) {
          const result = loop.step(apply, { driver: "external" });
          expect(result.kind).toBe("advanced");
          // UI / render snapshots never evaluate or advance.
          const beforeUiEvals = controller.getStats().evaluations;
          const ui = loop.getUiSnapshot();
          expect(ui.token).toEqual(loop.getToken());
          expect(ui.interpolationAlpha).toBe(0);
          loop.update(1 / 60, () => { throw new Error("render accumulator must not run under external driver"); });
          expect(controller.getStats().evaluations).toBe(beforeUiEvals);
        }
      } else {
        let frameIndex = 0;
        while (loop.getToken().step < totalSteps && frameIndex < 2000) {
          const frameDt = frameSchedule[frameIndex % frameSchedule.length]!;
          frameIndex += 1;
          loop.update(frameDt, apply);
          const beforeUiEvals = controller.getStats().evaluations;
          loop.getUiSnapshot();
          loop.host.getDisplayState(0.4);
          expect(controller.getStats().evaluations).toBe(beforeUiEvals);
        }
      }

      return {
        finalRoll: plant.getRoll(),
        committedState: controller.getCommittedState(),
        acceptedTokens,
        stats: controller.getStats(),
        gAccumulator,
      };
    };

    const external = runClosedLoop("external-single-step", []);
    const at60Fps = runClosedLoop("render-accumulator", [1 / 60]);
    const at30Fps = runClosedLoop("render-accumulator", [1 / 30]);
    const at144Fps = runClosedLoop("render-accumulator", [1 / 144]);
    const uneven = runClosedLoop("render-accumulator", [0.005, 0.023, 0.008, 0.041, 0.011]);

    for (const run of [at60Fps, at30Fps, at144Fps, uneven]) {
      expect(run.acceptedTokens).toEqual(external.acceptedTokens);
      expect(run.finalRoll.rollRad).toBe(external.finalRoll.rollRad);
      expect(run.finalRoll.rollRateRadS).toBe(external.finalRoll.rollRateRadS);
      expect(run.finalRoll.latDeg).toBe(external.finalRoll.latDeg);
      expect(run.committedState).toEqual(external.committedState);
      expect(run.stats.commits).toBe(totalSteps);
      expect(run.stats.evaluations).toBe(totalSteps);
      expect(run.gAccumulator).toBeCloseTo(totalSteps * dt, 12);
    }
  });

  it("discards candidate state on held step, resets on discontinuity/reset, and rejects stale generations", () => {
    const plant = createFakeRollPlant(60);
    const controller = makeFakeWingLevelController(1);
    const discontinuities: StepDiscontinuityEvent[] = [];
    const onStep = vi.fn();

    const host = createAcceptedStepHost(plant.sdk, onStep, {
      physicsHz: 60,
      initialDriver: "external",
    });
    host.onDiscontinuity(event => discontinuities.push(event));

    // Step 1: accepted -> committed state advances once, onStep called once.
    const token0 = host.getToken();
    const eval0 = controller.evaluateForStep(plant.sampleForController(token0, 0));
    expect(eval0.ok).toBe(true);
    // Prior committed state is NOT mutated before step acceptance!
    expect(controller.getCommittedState()).toEqual(C172_WING_LEVEL_INITIAL_STATE);
    const res0 = host.step(() => {
      if (eval0.ok) plant.setAileron(eval0.candidate.outputs["actuator.aileron"]!);
      return true;
    }, { driver: "external" });
    expect(res0.kind).toBe("advanced");
    expect(controller.commitIfAccepted(res0)).toBe("committed");
    expect(onStep).toHaveBeenCalledTimes(1);
    const stateAfterStep1 = { ...controller.getCommittedState() };
    expect(stateAfterStep1.bankIntegralRadSec).toBeGreaterThan(0);

    // Step 2: held by input -> candidate discarded, prior state untouched, onStep NOT called.
    const token1 = host.getToken();
    const evalHeld = controller.evaluateForStep(plant.sampleForController(token1, 0));
    expect(evalHeld.ok).toBe(true);
    const resHeld = host.step(() => false, { driver: "external" });
    expect(resHeld.kind).toBe("held");
    if (resHeld.kind === "held") expect(resHeld.cause).toBe("input-held");
    expect(controller.commitIfAccepted(resHeld)).toBe("discarded");
    expect(controller.getCommittedState()).toEqual(stateAfterStep1);
    expect(host.getToken()).toEqual(token1);
    expect(onStep).toHaveBeenCalledTimes(1);

    // Step 3: paused hold -> does not call applyInputs, onStep NOT called.
    host.setPaused(true);
    const applySpy = vi.fn(() => true);
    const resPaused = host.step(applySpy, { driver: "external" });
    expect(resPaused.kind).toBe("held");
    if (resPaused.kind === "held") expect(resPaused.cause).toBe("paused");
    expect(applySpy).not.toHaveBeenCalled();
    expect(onStep).toHaveBeenCalledTimes(1);
    host.setPaused(false);

    // Step 4: input-reset discontinuity -> generation bumps, controller resets to initial state, onStep NOT called.
    const evalBeforeReset = controller.evaluateForStep(plant.sampleForController(host.getToken(), 0));
    expect(evalBeforeReset.ok).toBe(true);
    const resReset = host.step(() => "reset", { driver: "external" });
    expect(resReset.kind).toBe("discontinuity");
    if (resReset.kind === "discontinuity") {
      expect(resReset.cause).toBe("input-reset");
      expect(resReset.previousGeneration).toBe(1);
      expect(resReset.token.generation).toBe(2);
      expect(resReset.token.step).toBe(0);
      expect(resReset.token.simTimeSec).toBe(0);
    }
    expect(controller.commitIfAccepted(resReset)).toBe("reset-discontinuity");
    expect(controller.getGeneration()).toBe(2);
    expect(controller.getCommittedState()).toEqual(C172_WING_LEVEL_INITIAL_STATE);
    expect(onStep).toHaveBeenCalledTimes(1);

    // Stale candidate from generation 1 CANNOT evaluate or commit in generation 2!
    const staleEval = controller.evaluateForStep(plant.sampleForController(token1, 0));
    expect(staleEval.ok).toBe(false);
    const resGen2Step1 = host.step(() => true, { driver: "external" });
    expect(resGen2Step1.kind).toBe("advanced");
    if (evalBeforeReset.ok) {
      expect(controller.commitCandidate(evalBeforeReset.candidate, resGen2Step1)).toBe("rejected-stale");
    }
    expect(controller.getCommittedState()).toEqual(C172_WING_LEVEL_INITIAL_STATE);
    expect(onStep).toHaveBeenCalledTimes(2);

    // Explicit reset(), model-change, authority-change each increment generation cleanly.
    const resetEvent = host.reset("reset");
    expect(resetEvent.previousGeneration).toBe(2);
    expect(resetEvent.generation).toBe(3);
    controller.resetForGeneration(resetEvent.generation);

    const modelEvent = host.advanceGeneration("model-change");
    expect(modelEvent.previousGeneration).toBe(3);
    expect(modelEvent.generation).toBe(4);
    expect(host.getToken().step).toBe(0);

    const authEvent = host.advanceGeneration("authority-change");
    expect(authEvent.previousGeneration).toBe(4);
    expect(authEvent.generation).toBe(5);
    expect(discontinuities.map(e => e.cause)).toEqual([
      "input-reset",
      "reset",
      "model-change",
      "authority-change",
    ]);
  });

  it("enforces single active driver and keeps render refresh read-only under an external driver", () => {
    const plant = createFakeRollPlant(60);
    const onStep = vi.fn();
    const loop = createFixedStepPhysicsLoop(plant.sdk, onStep, { physicsHz: 60 });

    expect(loop.getActiveDriver()).toBe("render-accumulator");
    expect(() => loop.step(() => true, { driver: "external" })).toThrow(/Cannot advance physics/);

    // Switch to external driver and verify render accumulator cannot advance or invoke applyInputs.
    loop.setActiveDriver("external", { bumpGeneration: true, cause: "authority-change" });
    expect(loop.getActiveDriver()).toBe("external");
    expect(loop.getToken().generation).toBe(2);

    const renderApply = vi.fn(() => true);
    const displayWhileExternal = loop.update(1 / 30, renderApply);
    expect(renderApply).not.toHaveBeenCalled();
    expect(onStep).not.toHaveBeenCalled();
    expect(displayWhileExternal.latDeg).toBeCloseTo(34, 6);

    const extStep = loop.step(() => true, { driver: "external" });
    expect(extStep.kind).toBe("advanced");
    expect(onStep).toHaveBeenCalledTimes(1);
    expect(loop.getUiSnapshot().interpolationAlpha).toBe(0);
    expect(loop.getUiSnapshot().token.step).toBe(1);

    // Return control to render accumulator cleanly with no accumulated backlog.
    loop.setActiveDriver("render-accumulator");
    expect(loop.getTimeAccounting().pendingSeconds).toBe(0);
    loop.update(1 / 60, () => true);
    expect(onStep).toHaveBeenCalledTimes(2);
  });

  it("detects unexpected native clock rewind as a discontinuity without calling onStep", () => {
    const plant = createFakeRollPlant(60);
    const onStep = vi.fn();
    const host = createAcceptedStepHost(plant.sdk, onStep, {
      physicsHz: 60,
      initialDriver: "external",
    });

    expect(host.step(() => true, { driver: "external" }).kind).toBe("advanced");
    expect(host.step(() => true, { driver: "external" }).kind).toBe("advanced");
    expect(onStep).toHaveBeenCalledTimes(2);

    // Simulate an unannounced JSBSim resetToInitialConditions(2) rewinding native sim-time to 0.
    plant.rewindClock(0);
    const res = host.step(() => true, { driver: "external" });
    expect(res.kind).toBe("discontinuity");
    if (res.kind === "discontinuity") {
      expect(res.cause).toBe("native-clock-discontinuity");
      expect(res.previousGeneration).toBe(1);
      expect(res.token.generation).toBe(2);
      expect(res.token.step).toBe(0);
    }
    expect(onStep).toHaveBeenCalledTimes(2);
  });

  it("preserves space coasting, atmospheric re-entry, and space fault discontinuity reporting", () => {
    const plant = createFakeRollPlant(60);
    const onStep = vi.fn();
    let coasting = true;
    let failSpace = false;

    const host = createAcceptedStepHost(plant.sdk, onStep, {
      physicsHz: 60,
      initialDriver: "external",
      spaceOwns: state => coasting && state.altMeters >= 100_000,
      spaceStep: (state, dtSeconds): FlightState | null => {
        if (failSpace) return null;
        return {
          ...state,
          altMeters: state.altMeters - 500 * dtSeconds,
          latDeg: state.latDeg + 0.0001,
        };
      },
      spaceReasons: state => (Number.isFinite(state.altMeters) ? [] : ["non-finite altitude"]),
    });

    // At 500 m/s descent and 60 Hz (~8.33 m/step): step 1 stays above 100 km,
    // step 2 crosses below 100 km (adopting back into atmosphere), step 3 runs in atmosphere.
    plant.sdk.setPropertyValue("position/h-sl-ft", 100_012 / 0.3048);
    host.reset();

    const s1 = host.step(() => true, { driver: "external" });
    expect(s1.kind).toBe("advanced");
    if (s1.kind === "advanced") {
      expect(s1.domain).toBe("space");
      expect(s1.snapshot.altMeters).toBeGreaterThan(100_000);
    }
    expect(onStep).toHaveBeenCalledTimes(1);

    const s2 = host.step(() => true, { driver: "external" });
    expect(s2.kind).toBe("advanced");
    if (s2.kind === "advanced") {
      expect(s2.domain).toBe("space");
      expect(s2.snapshot.altMeters).toBeLessThan(100_000);
    }
    expect(onStep).toHaveBeenCalledTimes(2);

    const s3 = host.step(() => true, { driver: "external" });
    expect(s3.kind).toBe("advanced");
    if (s3.kind === "advanced") {
      expect(s3.domain).toBe("atmosphere");
    }
    expect(onStep).toHaveBeenCalledTimes(3);

    // Space fault reports discontinuity and preserves last valid snapshot.
    plant.sdk.setPropertyValue("position/h-sl-ft", 120_000 / 0.3048);
    host.reset();
    const validBeforeFault = host.getUiSnapshot().state;
    failSpace = true;
    const faulted = host.step(() => true, { driver: "external" });
    expect(faulted.kind).toBe("discontinuity");
    if (faulted.kind === "discontinuity") {
      expect(faulted.cause).toBe("space-fault");
      expect(faulted.fault).toMatch(/Space flight stopped/);
      expect(faulted.snapshot.altMeters).toBeCloseTo(validBeforeFault.altMeters, 3);
    }
    expect(onStep).toHaveBeenCalledTimes(3);
    expect(host.getUiSnapshot().fault).toMatch(/Space flight stopped/);
    coasting = false;
  });

  it("rejects non-finite, missing, or out-of-range controller outputs before mutating state", () => {
    const plant = createFakeRollPlant(60);
    const badSession = createControllerStepSession<WingLevelControllerState>({
      outputMode: "actuator-request",
      targetProfileId: C172_WING_LEVEL_PROFILE_ID,
      outputPorts: C172_WING_LEVEL_OUTPUT_PORTS,
      initialState: () => ({ ...C172_WING_LEVEL_INITIAL_STATE }),
      evaluate: (sample, state) => ({
        version: CONTROLLER_CONTRACT_VERSION,
        outputMode: "actuator-request",
        targetProfileId: C172_WING_LEVEL_PROFILE_ID,
        token: sample.token,
        generation: sample.generation,
        step: sample.step,
        simTimeSec: sample.simTimeSec,
        dtSec: sample.dtSec,
        outputs: { "actuator.aileron": Number.NaN },
        nextState: { bankIntegralRadSec: 42, previousBankRad: state.previousBankRad },
      }),
    });

    const host = createAcceptedStepHost(plant.sdk, undefined, { physicsHz: 60 });
    const outcome = badSession.evaluateForStep(plant.sampleForController(host.getToken(), 0));
    expect(outcome.ok).toBe(false);
    expect(badSession.getCommittedState()).toEqual(C172_WING_LEVEL_INITIAL_STATE);
    expect(badSession.getPendingCandidate()).toBeNull();
    expect(badSession.getStats().invalidCandidates).toBe(1);
  });

  it("projects local-acceleration readings into controller signals and vertical-acceleration telemetry", () => {
    expect(LOCAL_ACCELERATION_SIGNAL_PORTS.map((p) => p.id)).toEqual([
      "accel.localVerticalG",
      "accel.localHorizontalG",
    ]);

    // Missing/unavailable reading produces absent signals and null telemetry, never zero.
    const missing = unavailableLocalAcceleration("missing-properties", ["accelerations/Nz"]);
    expect(localAccelerationSignalsFromReading(missing)).toEqual({});
    const missingTelemetry = createVerticalAccelerationTelemetry({
      requestedVerticalG: 0,
      feasibleVerticalG: 0,
      reading: missing,
    });
    expect(missingTelemetry.measuredVerticalG).toBeNull();
    expect(missingTelemetry.measuredHorizontalG).toBeNull();

    // Coordinated 60° bank at 2 g normal -> ~0 vertical, ~1.732 g horizontal.
    const sample = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: 2,
      rollRad: Math.PI / 3,
      pitchRad: 0,
      yawRad: 0,
      localGravityG: 1,
    })!;
    const reading = { available: true as const, sample };
    const signals = localAccelerationSignalsFromReading(reading);
    expect(signals["accel.localVerticalG"]?.value).toBeCloseTo(0, 10);
    expect(signals["accel.localVerticalG"]?.unit).toBe("g");
    expect(signals["accel.localHorizontalG"]?.value).toBeCloseTo(Math.sqrt(3), 10);

    const telemetry = createVerticalAccelerationTelemetry({
      requestedVerticalG: 0,
      feasibleVerticalG: 0,
      reading,
      pilotG: 2.02,
    });
    expect(telemetry.requestedVerticalG).toBe(0);
    expect(telemetry.feasibleVerticalG).toBe(0);
    expect(telemetry.measuredVerticalG).toBeCloseTo(0, 10);
    expect(telemetry.measuredHorizontalG).toBeCloseTo(Math.sqrt(3), 10);
    expect(telemetry.pilotG).toBe(2.02);

    const candidate = {
      ...CONTROLLER_STEP_FIXTURE_V1.candidateResult,
      telemetry: { verticalAcceleration: telemetry },
    };
    expect(
      validateControllerCandidate(
        candidate,
        CONTROLLER_STEP_FIXTURE_V1.preStepSample.token,
        CONTROLLER_STEP_FIXTURE_V1.outputPorts,
      ),
    ).toEqual({ ok: true });
  });
});
