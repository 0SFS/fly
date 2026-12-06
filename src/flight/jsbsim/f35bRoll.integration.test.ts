// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { ENGINE_MODEL_IDS, type EngineModelId } from "./fdmProfiles";
import { runF35bRollFixture } from "./f35bRollFixture";

/**
 * Narrow clean and disturbed F-35B roll fixtures for R2.
 *
 * Keeps clean neutral-stick flight, injected synthetic bias, and non-default
 * rate/autopilot instabilities strictly separate.
 */
describe("F-35B clean neutral-stick roll stability at 60 Hz, 10,000 ft", () => {
  const pairedCases: Array<{
    label: string;
    engineModel: EngineModelId;
    airspeedKts: number;
    throttle: number;
    maxBankLimitDeg: number;
  }> = ENGINE_MODEL_IDS.flatMap(engineModel => [
    { label: `${engineModel} 300 KCAS / cruise throttle 0.48`, engineModel, airspeedKts: 300, throttle: 0.48, maxBankLimitDeg: 0.02 },
    { label: `${engineModel} 650 KCAS / dry throttle 0.60`, engineModel, airspeedKts: 650, throttle: 0.60, maxBankLimitDeg: 0.01 },
    { label: `${engineModel} 650 KCAS / full throttle 1.00`, engineModel, airspeedKts: 650, throttle: 1.00, maxBankLimitDeg: 0.01 },
  ]);

  it.each(pairedCases)("stays level in calm clean flight: $label", async ({
    engineModel,
    airspeedKts,
    throttle,
    maxBankLimitDeg,
  }) => {
    const result = await runF35bRollFixture({
      engineModel,
      airspeedKts,
      throttle,
      physicsHz: 60,
      seconds: 15,
    });

    // Zero decoded and post-arbiter roll commands under pilot ownership in Auto FBW.
    expect(result.lastSample.decodedAileron).toBe(0);
    expect(result.lastSample.decodedRollTrim).toBe(0);
    expect(result.lastSample.postArbiterAileron).toBe(0);
    expect(result.lastSample.postArbiterRollTrim).toBe(0);
    expect(result.lastSample.rollOwner).toBe("pilot");
    expect(result.lastSample.controlLawMode).toBe(0);
    expect(result.lastSample.fbwEnabled).toBe(1);

    // No propulsion/external roll asymmetry or lateral CG offset.
    expect(result.maxAbsPropulsionRollMomentLbFt).toBe(0);
    expect(result.maxAbsExternalRollMomentLbFt).toBeLessThan(1e-12);
    expect(result.maxAbsCgYIn).toBe(0);

    // Reference 650 KCAS / full throttle stays within ~0.006 deg in both variants.
    expect(result.maxAbsBankDeg).toBeLessThan(maxBankLimitDeg);
    expect(result.firstBankDivergence).toBeNull();
    expect(result.firstSurfaceDivergence).toBeNull();
  });
});

describe("F-35B disturbed roll fixtures (injected synthetic bias / torque, distinct from clean flight)", () => {
  it("reproduces ~16 deg bank in 15 s from an injected 1% stick bias at 650 KCAS / full throttle", async () => {
    const result = await runF35bRollFixture({
      engineModel: "plant",
      airspeedKts: 650,
      throttle: 1.0,
      physicsHz: 60,
      seconds: 15,
      injectedStickBias: 0.01,
      disturbanceStartSec: 1.0,
    });

    expect(result.lastSample.decodedAileron).toBeCloseTo(0.01, 6);
    expect(result.lastSample.postArbiterAileron).toBeCloseTo(0.01, 6);
    expect(result.lastSample.fbwEnabled).toBe(1);
    expect(result.maxAbsBankDeg).toBeGreaterThan(15);
    expect(result.maxAbsBankDeg).toBeLessThan(17);
    expect(result.firstBankDivergence).not.toBeNull();
    expect(result.firstBankDivergence!.elapsedSeconds).toBeGreaterThan(1.0);
    expect(result.firstBankDivergence!.elapsedSeconds).toBeLessThan(1.5);
    expect(result.maxAbsPropulsionRollMomentLbFt).toBe(0);
  });

  it("reproduces ~3.2 deg bank in 15 s from an injected 1% roll-trim wheel bias at 650 KCAS / full throttle", async () => {
    const result = await runF35bRollFixture({
      engineModel: "plant",
      airspeedKts: 650,
      throttle: 1.0,
      physicsHz: 60,
      seconds: 15,
      injectedRollTrimWheelBias: 0.01,
      disturbanceStartSec: 1.0,
    });

    expect(result.lastSample.decodedAileron).toBe(0);
    expect(result.lastSample.decodedRollTrim).toBeCloseTo(0.01, 6);
    expect(result.lastSample.fbwEnabled).toBe(1);
    expect(result.maxAbsBankDeg).toBeGreaterThan(2.8);
    expect(result.maxAbsBankDeg).toBeLessThan(3.6);
    expect(result.firstBankDivergence).not.toBeNull();
    expect(result.maxAbsPropulsionRollMomentLbFt).toBe(0);
  });

  it("arrests a 5,000 lb-ft external roll-moment step under 60 Hz FBW", async () => {
    const result = await runF35bRollFixture({
      engineModel: "plant",
      airspeedKts: 650,
      throttle: 1.0,
      physicsHz: 60,
      seconds: 15,
      externalRollMomentLbFt: 5_000,
      disturbanceStartSec: 1.0,
    });

    expect(result.maxAbsExternalRollMomentLbFt).toBeCloseTo(5_000, 1);
    expect(result.maxAbsBankDeg).toBeLessThan(1.0);
    expect(Math.abs(result.lastSample.pDegS)).toBeLessThan(0.05);
    expect(Math.abs(result.lastSample.lAeroLbFt + result.lastSample.lExternalLbFt)).toBeLessThan(50);
  });
});

describe("F-35B non-default clean neutral-stick high-speed instabilities (R2 regressions)", () => {
  it("stays level at 30 Hz when FBW is disabled (manual control law baseline)", async () => {
    const result = await runF35bRollFixture({
      engineModel: "plant",
      airspeedKts: 650,
      throttle: 1.0,
      physicsHz: 30,
      seconds: 15,
      controlLaw: "manual",
    });

    expect(result.lastSample.fbwEnabled).toBe(0);
    expect(result.maxAbsBankDeg).toBeLessThan(0.02);
    expect(result.firstBankDivergence).toBeNull();
  });

  // Known failing regression for R2: at 30 Hz (osfs.physics.rate = "30"), the
  // native FBW yaw/rudder PID destabilizes above ~450 KCAS and couples into
  // ~10 deg bank oscillation (~7.4 deg empirical) with zero pilot input.
  it.fails("stays level at 30 Hz with Auto FBW engaged at 650 KCAS / full throttle", async () => {
    const result = await runF35bRollFixture({
      engineModel: "plant",
      airspeedKts: 650,
      throttle: 1.0,
      physicsHz: 30,
      seconds: 15,
      controlLaw: "auto",
    });

    expect(result.lastSample.decodedAileron).toBe(0);
    expect(result.lastSample.postArbiterAileron).toBe(0);
    expect(result.maxAbsBankDeg).toBeLessThan(0.1);
  });

  // Known failing regression for R2: at 60 Hz with built-in autopilot engaged
  // at 650 KCAS, switching fcs/full-stick-roll-rate-deg_sec to 636.62 deg/s
  // under our-ap ownership over-gains the roll loop into >60 deg divergence.
  it.fails("stays level at 60 Hz with built-in autopilot engaged at 650 KCAS / full throttle", async () => {
    const result = await runF35bRollFixture({
      engineModel: "plant",
      airspeedKts: 650,
      throttle: 1.0,
      physicsHz: 60,
      seconds: 15,
      controlLaw: "auto",
      autopilotEngaged: true,
    });

    expect(result.lastSample.decodedAileron).toBe(0);
    expect(result.lastSample.rollOwner).toBe("our-ap");
    expect(result.maxAbsBankDeg).toBeLessThan(1.0);
  });
});
