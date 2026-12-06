// @vitest-environment jsdom

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PHYSICS_RATES_HZ } from "../physics/physicsRate";
import { ENGINE_MODEL_IDS, type EngineModelId } from "./fdmProfiles";
import {
  REPRODUCED_LEGACY_PUSH_SEGMENTS,
  runF35bPitchFixture,
} from "./f35bPitchFixture";

const recordPath = process.env.OSFS_RECORD_PITCH_FIXTURES;
const recordedResults: Record<string, unknown> = {};
const round = (v: number | null | undefined, digits = 4): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Number(v.toFixed(digits)) : null;

afterAll(() => {
  if (!recordPath) return;
  mkdirSync(path.dirname(recordPath), { recursive: true });
  writeFileSync(
    recordPath,
    JSON.stringify({ recordedAt: new Date().toISOString(), results: recordedResults }, null, 2),
  );
});

/**
 * Real-WASM + real-browser-input-path verification suite for the integrated
 * F-35B conventional earth-relative vertical-acceleration pitch controller,
 * exclusive pitch-trim ownership, bounded vertical-authority fallback,
 * Manual/AP/STOVL handoffs, profile physics rates (30/60/120 Hz), both
 * aircraft variants (coupled plant & empirical), and selectable Legacy mode.
 *
 * Exercises createBrowserInputSource -> BindingRuntime -> createFlightGamepadAdapter
 * -> FlightInputManager (setGamepadToolsActive(true)) -> ControlArbiter ->
 * stepF35BPitchController / stepPitchAutoTrim -> applyFlightControls ->
 * real JSBSim WASM + createJsbsimLocalAccelerationSampler.
 */

describe("F-35B default vertical-accel: coordinated 60° bank (both variants)", () => {
  it.each(ENGINE_MODEL_IDS)(
    "holds ~2 g body-normal, ~0 g vertical, ~1.73 g horizontal in a coordinated 60° bank without leveling wings (%s)",
    async (engineModel: EngineModelId) => {
      const result = await runF35bPitchFixture({
        engineModel,
        airspeedKts: 420,
        altFt: 10_000,
        initialPhiDeg: 60,
        initialThetaDeg: 2.0,
        throttle: 0.9,
        physicsHz: 60,
        controlLaw: "auto",
        pitchMode: "vertical-accel",
        autoPitchTrim: true,
        inputDevice: "gamepad",
        segments: [{ durationSec: 4.0, pitchStick: 0.0, coordinateTurn: true }],
      });

      const settleWindow = result.samples.filter((s) => s.elapsedSeconds >= 2.0 && s.elapsedSeconds <= 3.8);
      const mean = (fn: (s: (typeof settleWindow)[number]) => number) =>
        settleWindow.reduce((acc, s) => acc + fn(s), 0) / settleWindow.length;

      const meanNz = mean((s) => s.nzCg);
      const meanNy = mean((s) => s.nyCg);
      const meanVertG = mean((s) => s.measuredVerticalG!);
      const meanHorizG = mean((s) => s.measuredHorizontalG!);
      const meanPhiDeg = mean((s) => s.phiDeg);

      recordedResults[`coordinated_60deg_bank_${engineModel}`] = {
        engineModel,
        meanPhiDeg: round(meanPhiDeg, 2),
        meanNzG: round(meanNz, 3),
        meanNyG: round(meanNy, 4),
        meanVertG: round(meanVertG, 4),
        meanHorizG: round(meanHorizG, 3),
        ownsPitchTrim: result.lastSample.ownsPitchTrim,
        minPitchTrimCmdNorm: round(result.minPitchTrimCmdNorm, 4),
      };

      expect(result.lastSample.useExternalCommand).toBe(true);
      expect(result.lastSample.ownsPitchTrim).toBe(true);
      expect(result.lastSample.pitchLawMode).toBe(1);
      expect(result.lastSample.verticalAuthorityMode).toBe("earth-vertical");
      expect(result.lastSample.requestedVerticalG).toBe(0);
      // Roll FBW keeps the ~60° bank; pitch law never levels wings.
      expect(Math.abs(meanPhiDeg - 60)).toBeLessThan(5);
      // Pilot rudder pedal keeps the turn coordinated (Ny ≈ 0).
      expect(Math.abs(meanNy)).toBeLessThan(0.08);
      // Coordinated 0 g net vertical at 60° bank yields ~2.0 g normal and ~1.73 g horizontal.
      expect(meanNz).toBeGreaterThan(1.85);
      expect(meanNz).toBeLessThan(2.15);
      expect(Math.abs(meanVertG)).toBeLessThan(0.15);
      expect(meanHorizG).toBeGreaterThan(1.55);
      expect(meanHorizG).toBeLessThan(1.9);
      // Exclusive pitch-trim ownership: generic pitch auto-trim did not wind up.
      expect(result.minPitchTrimCmdNorm).toBeCloseTo(-0.059, 3);
    },
  );

  it("still holds ~0 g net earth-relative vertical acceleration in a feet-off (uncoordinated) 60° bank", async () => {
    const result = await runF35bPitchFixture({
      engineModel: "plant",
      airspeedKts: 420,
      altFt: 10_000,
      initialPhiDeg: 60,
      initialThetaDeg: 2.0,
      throttle: 0.9,
      physicsHz: 60,
      controlLaw: "auto",
      pitchMode: "vertical-accel",
      autoPitchTrim: true,
      inputDevice: "gamepad",
      segments: [{ durationSec: 4.0, pitchStick: 0.0 }],
    });

    const settleWindow = result.samples.filter((s) => s.elapsedSeconds >= 2.0 && s.elapsedSeconds <= 3.8);
    const meanVertG = settleWindow.reduce((acc, s) => acc + s.measuredVerticalG!, 0) / settleWindow.length;
    const meanNz = settleWindow.reduce((acc, s) => acc + s.nzCg, 0) / settleWindow.length;
    const meanNy = settleWindow.reduce((acc, s) => acc + s.nyCg, 0) / settleWindow.length;

    recordedResults.uncoordinated_60deg_bank_plant = {
      meanVertG: round(meanVertG, 4),
      meanNzG: round(meanNz, 3),
      meanNyG: round(meanNy, 3),
      minPitchTrimCmdNorm: round(result.minPitchTrimCmdNorm, 4),
    };

    expect(Math.abs(meanVertG)).toBeLessThan(0.15);
    expect(result.lastSample.ownsPitchTrim).toBe(true);
    expect(result.minPitchTrimCmdNorm).toBeCloseTo(-0.059, 3);
  });
});

describe("F-35B default vertical-accel: feasible pull, push, release, and pull-to-push regressions", () => {
  it.each([
    { label: "gamepad half push (+0.5), trim ON", inputDevice: "gamepad" as const, pushStick: 0.5 },
    { label: "keyboard full push (KeyW +1.0), trim ON", inputDevice: "keyboard" as const, pushStick: 1.0 },
  ])("pitches nose down with negative vertical acceleration from neutral: $label", async ({
    inputDevice,
    pushStick,
  }) => {
    const result = await runF35bPitchFixture({
      engineModel: "plant",
      airspeedKts: 500,
      altFt: 10_000,
      throttle: 0.85,
      physicsHz: 60,
      controlLaw: "auto",
      pitchMode: "vertical-accel",
      autoPitchTrim: true,
      inputDevice,
      segments: [
        { durationSec: 1.0, pitchStick: 0.0 },
        { durationSec: 1.5, pitchStick: pushStick },
        { durationSec: 2.5, pitchStick: 0.0 },
      ],
      pushSegmentIndex: 1,
    });

    const releaseTail = result.samples.filter((s) => s.elapsedSeconds >= 4.2);
    const meanReleaseVert = releaseTail.reduce((a, s) => a + s.measuredVerticalG!, 0) / releaseTail.length;

    recordedResults[`neutral_push_${inputDevice}`] = {
      pushStick,
      atPushPlus05sReqVertG: round(result.atPushPlus05s!.requestedVerticalG, 3),
      atPushPlus05sElevPosNorm: round(result.atPushPlus05s!.elevatorPosNorm, 4),
      atPushPlus05sMeasVertG: round(result.atPushPlus05s!.measuredVerticalG, 3),
      atPushPlus05sQDegS: round(result.atPushPlus05s!.qDegS, 2),
      delayToPositiveActuatorSec: result.delayToPositiveActuatorSec,
      delayToMeasuredVertNegSec: result.delayToMeasuredVertNegSec,
      meanReleaseVertG: round(meanReleaseVert, 4),
      minPitchTrimCmdNorm: round(result.minPitchTrimCmdNorm, 4),
    };

    expect(result.atPushPlus05s).not.toBeNull();
    expect(result.atPushPlus05s!.pitchOwner).toBe("pilot");
    expect(result.atPushPlus05s!.useExternalCommand).toBe(true);
    expect(result.atPushPlus05s!.ownsPitchTrim).toBe(true);
    expect(result.atPushPlus05s!.pitchLawMode).toBe(1);
    expect(result.atPushPlus05s!.requestedVerticalG!).toBeLessThan(-1.5);
    expect(result.atPushPlus05s!.elevatorPosNorm).toBeGreaterThan(result.pushStartSample.elevatorPosNorm);
    expect(result.atPushPlus05s!.measuredVerticalG!).toBeLessThan(-1.0);
    expect(result.atPushPlus05s!.qDegS).toBeLessThan(-4);
    expect(result.delayToPositiveActuatorSec!).toBeLessThan(0.15);
    expect(result.delayToMeasuredVertNegSec!).toBeLessThan(0.35);

    // Release returns smoothly near 0 g earth-relative vertical acceleration.
    expect(Math.abs(meanReleaseVert)).toBeLessThan(0.25);
  });

  it.each(ENGINE_MODEL_IDS)(
    "resolves 650 KCAS 60 Hz pull -> release -> +0.5 push regression with default autoTrim ON (%s)",
    async (engineModel: EngineModelId) => {
      const result = await runF35bPitchFixture({
        engineModel,
        airspeedKts: 650,
        altFt: 10_000,
        throttle: 1.0,
        physicsHz: 60,
        controlLaw: "auto",
        pitchMode: "vertical-accel",
        autoPitchTrim: true,
        inputDevice: "gamepad",
        segments: REPRODUCED_LEGACY_PUSH_SEGMENTS,
      });

      recordedResults[`pull_release_push_650kt_${engineModel}`] = {
        engineModel,
        minPitchTrimCmdNorm: round(result.minPitchTrimCmdNorm, 4),
        blockedPush: result.firstBlockedPushSample !== null,
        delayToPositiveActuatorSec: result.delayToPositiveActuatorSec,
        delayToMeasuredVertNegSec: result.delayToMeasuredVertNegSec,
        delayToNoseDownRateSec: result.delayToNoseDownRateSec,
        delayToThetaDrop05DegSec: result.delayToThetaDrop05DegSec,
        maxThetaGainDuringPushDeg: round(result.maxThetaGainDuringPushDeg, 3),
        atPushPlus05sMeasVertG: round(result.atPushPlus05s!.measuredVerticalG, 3),
      };

      // Exclusive pitch-trim ownership prevents generic auto-trim windup.
      expect(result.pushStartSample.ownsPitchTrim).toBe(true);
      expect(result.pushStartSample.pitchLawMode).toBe(1);
      expect(result.minPitchTrimCmdNorm).toBeCloseTo(-0.059, 3);

      // Browser input reaches JSBSim cleanly under pilot ownership.
      expect(result.atPushPlus05s!.pitchOwner).toBe("pilot");
      expect(result.atPushPlus05s!.rawBrowserGamepadAxisY).toBeCloseTo(-0.5, 4);
      expect(result.atPushPlus05s!.rawPitchAxis).toBeCloseTo(0.5, 4);
      expect(result.atPushPlus05s!.effectivePitchAxis).toBeGreaterThan(0.48);

      // Prompt nose-down response with zero push blockage.
      expect(result.firstBlockedPushSample).toBeNull();
      expect(result.delayToPositiveActuatorSec!).toBeLessThan(0.2);
      expect(result.delayToMeasuredVertNegSec!).toBeLessThan(0.4);
      expect(result.delayToNoseDownRateSec!).toBeLessThan(0.35);
      expect(result.delayToThetaDrop05DegSec!).toBeLessThan(0.5);
      expect(result.maxThetaGainDuringPushDeg).toBeLessThan(0.5);
      expect(result.atPushPlus05s!.measuredVerticalG!).toBeLessThan(-1.0);
    },
  );

  it("resolves immediate pull-to-push (0 s release) and 3 s pull -> keyboard KeyW push regressions", async () => {
    const immediate = await runF35bPitchFixture({
      engineModel: "plant",
      airspeedKts: 650,
      altFt: 10_000,
      throttle: 1.0,
      physicsHz: 60,
      controlLaw: "auto",
      pitchMode: "vertical-accel",
      autoPitchTrim: true,
      inputDevice: "gamepad",
      segments: [
        { durationSec: 2.0, pitchStick: -1.0 },
        { durationSec: 2.5, pitchStick: 0.5 },
      ],
    });

    recordedResults.immediate_pull_to_push_650kt = {
      minPitchTrimCmdNorm: round(immediate.minPitchTrimCmdNorm, 4),
      blockedPush: immediate.firstBlockedPushSample !== null,
      delayToPositiveActuatorSec: immediate.delayToPositiveActuatorSec,
      delayToMeasuredVertNegSec: immediate.delayToMeasuredVertNegSec,
      atPushPlus10sMeasVertG: round(immediate.atPushPlus10s!.measuredVerticalG, 3),
    };

    expect(immediate.minPitchTrimCmdNorm).toBeCloseTo(-0.059, 3);
    expect(immediate.firstBlockedPushSample).toBeNull();
    expect(immediate.delayToPositiveActuatorSec!).toBeLessThan(0.35);
    expect(immediate.delayToMeasuredVertNegSec!).toBeLessThan(0.75);
    expect(immediate.atPushPlus10s!.measuredVerticalG!).toBeLessThan(-1.0);

    const keyboard = await runF35bPitchFixture({
      engineModel: "plant",
      airspeedKts: 650,
      altFt: 10_000,
      throttle: 1.0,
      physicsHz: 60,
      controlLaw: "auto",
      pitchMode: "vertical-accel",
      autoPitchTrim: true,
      inputDevice: "keyboard",
      segments: [
        { durationSec: 3.0, pitchStick: -1.0 },
        { durationSec: 1.0, pitchStick: 0.0 },
        { durationSec: 2.5, pitchStick: 1.0 },
      ],
    });

    recordedResults.keyboard_3s_pull_to_KeyW_push_650kt = {
      minPitchTrimCmdNorm: round(keyboard.minPitchTrimCmdNorm, 4),
      blockedPush: keyboard.firstBlockedPushSample !== null,
      delayToPositiveActuatorSec: keyboard.delayToPositiveActuatorSec,
      delayToMeasuredVertNegSec: keyboard.delayToMeasuredVertNegSec,
      atPushPlus05sMeasVertG: round(keyboard.atPushPlus05s!.measuredVerticalG, 3),
    };

    expect(keyboard.minPitchTrimCmdNorm).toBeCloseTo(-0.059, 3);
    expect(keyboard.atPushPlus05s!.rawBrowserKeyCode).toBe("KeyW");
    expect(keyboard.atPushPlus05s!.rawPitchAxis).toBeCloseTo(1.0, 4);
    expect(keyboard.firstBlockedPushSample).toBeNull();
    expect(keyboard.delayToPositiveActuatorSec!).toBeLessThan(0.15);
    expect(keyboard.delayToMeasuredVertNegSec!).toBeLessThan(0.4);
    expect(keyboard.atPushPlus05s!.measuredVerticalG!).toBeLessThan(-2.0);
  });
});

describe("F-35B default vertical-accel: low authority (low qbar, near-90° bank, inverted)", () => {
  it("protects AoA envelope at low dynamic pressure and recovers cleanly on release", async () => {
    const result = await runF35bPitchFixture({
      engineModel: "plant",
      airspeedKts: 155,
      altFt: 10_000,
      initialThetaDeg: 9.0,
      throttle: 1.0,
      physicsHz: 60,
      controlLaw: "auto",
      pitchMode: "vertical-accel",
      autoPitchTrim: true,
      inputDevice: "gamepad",
      segments: [
        { durationSec: 0.5, pitchStick: 0.0 },
        { durationSec: 2.0, pitchStick: -1.0 },
        { durationSec: 4.0, pitchStick: 0.0 },
      ],
    });

    const maxAlphaDeg = Math.max(...result.samples.map((s) => s.alphaDeg));
    expect(result.samples.some((s) => s.saturation.gLimited)).toBe(true);
    expect(maxAlphaDeg).toBeLessThan(26.5);
    expect(result.samples.every((s) => Number.isFinite(s.pitchExternalCmdNorm))).toBe(true);
    expect(Math.abs(result.lastSample.measuredVerticalG!)).toBeLessThan(0.35);

    // Very-low-qbar check (< 45 psf): qbarAuthority fades cleanly with zero NaN/divergence.
    const veryLowQ = await runF35bPitchFixture({
      engineModel: "plant",
      airspeedKts: 105,
      altFt: 10_000,
      initialThetaDeg: 12.0,
      throttle: 1.0,
      physicsHz: 60,
      controlLaw: "auto",
      pitchMode: "vertical-accel",
      autoPitchTrim: true,
      inputDevice: "gamepad",
      segments: [
        { durationSec: 0.5, pitchStick: 0.0 },
        { durationSec: 0.8, pitchStick: -0.5 },
        { durationSec: 0.8, pitchStick: 0.0 },
      ],
    });

    const minQbarAuth = Math.min(...veryLowQ.samples.map((s) => s.qbarAuthority));
    const minQbarPsf = Math.min(...veryLowQ.samples.map((s) => s.qbarPsf));
    recordedResults.low_qbar = {
      aoaProtection155kt: {
        maxAlphaDeg: round(maxAlphaDeg, 2),
        gLimitedTriggered: true,
        finalMeasVertG: round(result.lastSample.measuredVerticalG, 3),
      },
      veryLowQbar105kt: {
        minQbarPsf: round(minQbarPsf, 2),
        minQbarAuthority: round(minQbarAuth, 3),
        lowQbarFlagTriggered: veryLowQ.samples.some((s) => s.saturation.lowQbar),
      },
    };

    expect(veryLowQ.samples.some((s) => s.saturation.lowQbar && s.qbarAuthority < 1)).toBe(true);
    expect(veryLowQ.samples.every((s) => Number.isFinite(s.pitchExternalCmdNorm) && Math.abs(s.pitchExternalCmdNorm) <= 1)).toBe(true);
  });

  it("handles near-90° bank and 180° inverted flight with bounded fallback, no sign reversal, and zero trim windup", async () => {
    for (const initialPhiDeg of [88, 180]) {
      const pullRun = await runF35bPitchFixture({
        engineModel: "plant",
        airspeedKts: 420,
        altFt: 10_000,
        initialPhiDeg,
        initialThetaDeg: 0,
        throttle: 0.9,
        physicsHz: 60,
        controlLaw: "auto",
        pitchMode: "vertical-accel",
        autoPitchTrim: true,
        inputDevice: "gamepad",
        gamepadResponseMode: "direct",
        segments: [
          { durationSec: 0.2, pitchStick: 0.0 },
          { durationSec: 0.6, pitchStick: -0.5 },
        ],
      });
      const pushRun = await runF35bPitchFixture({
        engineModel: "plant",
        airspeedKts: 420,
        altFt: 10_000,
        initialPhiDeg,
        initialThetaDeg: 0,
        throttle: 0.9,
        physicsHz: 60,
        controlLaw: "auto",
        pitchMode: "vertical-accel",
        autoPitchTrim: true,
        inputDevice: "gamepad",
        gamepadResponseMode: "direct",
        segments: [
          { durationSec: 0.2, pitchStick: 0.0 },
          { durationSec: 0.6, pitchStick: 0.5 },
        ],
      });

      const pullFallback = pullRun.samples.filter((s) => s.saturation.verticalAuthorityFallback);
      const pushFallback = pushRun.samples.filter((s) => s.saturation.verticalAuthorityFallback);
      expect(pullFallback.length).toBeGreaterThan(20);
      expect(pushFallback.length).toBeGreaterThan(20);
      if (initialPhiDeg === 180) {
        expect(pullFallback.every((s) => s.saturation.verticalAuthorityReversed)).toBe(true);
      }

      // Zero trim windup while in fallback: trimAlphaDeg stays constant across consecutive fallback ticks.
      const fallbackTrimDeltas: number[] = [];
      for (let i = 2; i < pullRun.samples.length; i++) {
        const prev = pullRun.samples[i - 1]!;
        const curr = pullRun.samples[i]!;
        if (prev.saturation.verticalAuthorityFallback && curr.saturation.verticalAuthorityFallback) {
          fallbackTrimDeltas.push(Math.abs(curr.trimAlphaDeg - prev.trimAlphaDeg));
        }
      }
      const maxFallbackTrimDelta = Math.max(0, ...fallbackTrimDeltas);
      expect(maxFallbackTrimDelta).toBeLessThan(1e-6);

      // No elevator sign reversal: pull produces more negative elevator than push.
      const pullEnd = pullRun.lastSample;
      const pushEnd = pushRun.lastSample;

      recordedResults[`low_authority_phi_${initialPhiDeg}deg`] = {
        initialPhiDeg,
        fallbackTicksPull: pullFallback.length,
        reversedFlag: pullFallback.every((s) => s.saturation.verticalAuthorityReversed),
        maxFallbackTrimAlphaDeltaDeg: round(maxFallbackTrimDelta, 8),
        pullEndElevPosNorm: round(pullEnd.elevatorPosNorm, 4),
        pushEndElevPosNorm: round(pushEnd.elevatorPosNorm, 4),
        pullEndNzG: round(pullEnd.nzCg, 3),
        pushEndNzG: round(pushEnd.nzCg, 3),
      };

      expect(pullEnd.elevatorPosNorm).toBeLessThan(pushEnd.elevatorPosNorm - 0.05);
      expect(pullEnd.nzCg).toBeGreaterThan(pushEnd.nzCg + 1.0);
      expect(pullRun.samples.every((s) => Number.isFinite(s.pitchExternalCmdNorm) && Math.abs(s.pitchExternalCmdNorm) <= 1)).toBe(true);
      expect(pushRun.samples.every((s) => Number.isFinite(s.pitchExternalCmdNorm) && Math.abs(s.pitchExternalCmdNorm) <= 1)).toBe(true);
    }
  });
});

describe("F-35B default vertical-accel: all profile physics rates (30, 60, 120 Hz)", () => {
  it.each(PHYSICS_RATES_HZ)(
    "stays stable and tracks pull -> push -> release cleanly at %i Hz",
    async (physicsHz) => {
      const result = await runF35bPitchFixture({
        engineModel: "plant",
        airspeedKts: 450,
        altFt: 10_000,
        throttle: 0.85,
        physicsHz,
        controlLaw: "auto",
        pitchMode: "vertical-accel",
        autoPitchTrim: true,
        inputDevice: "gamepad",
        segments: [
          { durationSec: 0.6, pitchStick: 0.0 },
          { durationSec: 1.2, pitchStick: -0.5 },
          { durationSec: 1.2, pitchStick: 0.5 },
          { durationSec: 2.5, pitchStick: 0.0 },
        ],
        pushSegmentIndex: 2,
      });

      const pullPeakVert = Math.max(
        ...result.samples.filter((s) => s.segmentIndex === 1).map((s) => s.measuredVerticalG!),
      );
      const pushMinVert = Math.min(
        ...result.samples.filter((s) => s.segmentIndex === 2).map((s) => s.measuredVerticalG!),
      );
      const releaseTail = result.samples.filter((s) => s.elapsedSeconds >= 4.8);
      const meanReleaseVert = releaseTail.reduce((a, s) => a + s.measuredVerticalG!, 0) / releaseTail.length;

      recordedResults[`physics_rate_${physicsHz}hz`] = {
        physicsHz,
        pullPeakVertG: round(pullPeakVert, 3),
        pushMinVertG: round(pushMinVert, 3),
        meanReleaseVertG: round(meanReleaseVert, 4),
        minPitchTrimCmdNorm: round(result.minPitchTrimCmdNorm, 4),
      };

      expect(pullPeakVert).toBeGreaterThan(1.8);
      expect(pushMinVert).toBeLessThan(-1.2);
      expect(Math.abs(meanReleaseVert)).toBeLessThan(0.25);
      expect(result.minPitchTrimCmdNorm).toBeCloseTo(-0.059, 3);
      expect(result.samples.every((s) => Number.isFinite(s.nzCg) && Number.isFinite(s.measuredVerticalG!))).toBe(true);
    },
  );
});

describe("F-35B default vertical-accel: Manual, Autopilot, and STOVL handoffs", () => {
  it("hands off cleanly to Manual and re-engages bumplessly on return to Auto FBW", async () => {
    const result = await runF35bPitchFixture({
      engineModel: "plant",
      airspeedKts: 450,
      altFt: 10_000,
      throttle: 0.85,
      physicsHz: 60,
      controlLaw: "auto",
      pitchMode: "vertical-accel",
      autoPitchTrim: true,
      inputDevice: "gamepad",
      segments: [
        { durationSec: 1.0, pitchStick: 0.0, controlLaw: "auto" },
        { durationSec: 0.6, pitchStick: -0.08, controlLaw: "manual" },
        { durationSec: 2.5, pitchStick: 0.0, controlLaw: "auto" },
      ],
    });

    const seg0 = result.samples.filter((s) => s.segmentIndex === 0);
    const seg1 = result.samples.filter((s) => s.segmentIndex === 1);
    const seg2 = result.samples.filter((s) => s.segmentIndex === 2);

    const lastManual = seg1[seg1.length - 1]!;
    const firstReturn = seg2[0]!;
    recordedResults.handoff_manual = {
      lastManualElevPosNorm: round(lastManual.elevatorPosNorm, 4),
      firstReturnActuatorCmd: round(firstReturn.pitchActuatorCommand, 4),
      reentryDeltaNorm: round(Math.abs(firstReturn.pitchActuatorCommand - lastManual.elevatorPosNorm), 4),
      finalMeasVertG: round(seg2[seg2.length - 1]!.measuredVerticalG, 4),
    };

    expect(seg0.every((s) => s.useExternalCommand && s.ownsPitchTrim && s.pitchLawMode === 1)).toBe(true);
    expect(seg1.every((s) => !s.useExternalCommand && !s.ownsPitchTrim && s.pitchLawMode === 0 && s.fbwEnabled === 0)).toBe(true);
    expect(seg2.every((s) => s.useExternalCommand && s.ownsPitchTrim && s.pitchLawMode === 1 && s.fbwEnabled === 1)).toBe(true);

    // In-envelope bumpless re-entry: first step of seg2 matches prior surface without a violent jump.
    expect(lastManual.alphaDeg).toBeLessThan(20);
    expect(Math.abs(firstReturn.pitchActuatorCommand - lastManual.elevatorPosNorm)).toBeLessThan(0.15);
    expect(Math.abs(seg2[seg2.length - 1]!.measuredVerticalG!)).toBeLessThan(0.25);
  });

  it("hands off cleanly to built-in Autopilot and returns cleanly to vertical-accel on disengage", async () => {
    const result = await runF35bPitchFixture({
      engineModel: "plant",
      airspeedKts: 450,
      altFt: 10_000,
      throttle: 0.85,
      physicsHz: 60,
      controlLaw: "auto",
      pitchMode: "vertical-accel",
      autoPitchTrim: true,
      inputDevice: "gamepad",
      segments: [
        { durationSec: 1.0, pitchStick: 0.0, autopilotEngaged: false },
        { durationSec: 1.5, pitchStick: 0.0, autopilotEngaged: true },
        { durationSec: 2.0, pitchStick: 0.0, autopilotEngaged: false },
      ],
    });

    const seg0 = result.samples.filter((s) => s.segmentIndex === 0);
    const seg1 = result.samples.filter((s) => s.segmentIndex === 1);
    const seg2 = result.samples.filter((s) => s.segmentIndex === 2);

    recordedResults.handoff_autopilot = {
      apPitchLawModeAllZero: seg1.every((s) => s.pitchLawMode === 0),
      returnPitchLawModeAllOne: seg2.every((s) => s.pitchLawMode === 1),
      finalMeasVertG: round(seg2[seg2.length - 1]!.measuredVerticalG, 4),
    };

    expect(seg0.every((s) => s.pitchOwner === "pilot" && s.useExternalCommand && s.ownsPitchTrim)).toBe(true);
    expect(seg1.every((s) => s.pitchOwner === "our-ap" && !s.useExternalCommand && !s.ownsPitchTrim && s.pitchLawMode === 0)).toBe(true);
    expect(seg2.every((s) => s.pitchOwner === "pilot" && s.useExternalCommand && s.ownsPitchTrim && s.pitchLawMode === 1)).toBe(true);
    expect(Math.abs(seg2[seg2.length - 1]!.measuredVerticalG!)).toBeLessThan(0.3);
  });

  it("stands down cleanly during STOVL conversion and stays bypassed while stovl-pos-norm > 0", async () => {
    const result = await runF35bPitchFixture({
      engineModel: "plant",
      airspeedKts: 220,
      altFt: 5_000,
      throttle: 0.85,
      physicsHz: 60,
      controlLaw: "auto",
      pitchMode: "vertical-accel",
      autoPitchTrim: true,
      inputDevice: "gamepad",
      segments: [
        { durationSec: 0.8, pitchStick: 0.0, stovlConversion: 0 },
        { durationSec: 1.5, pitchStick: 0.0, stovlConversion: 0.5 },
        { durationSec: 0.8, pitchStick: 0.0, stovlConversion: 0 },
      ],
    });

    const seg0 = result.samples.filter((s) => s.segmentIndex === 0);
    const seg1 = result.samples.filter((s) => s.segmentIndex === 1);
    const seg2 = result.samples.filter((s) => s.segmentIndex === 2);
    const retracting = seg2.filter((s) => s.stovlPosNorm > 0);

    recordedResults.handoff_stovl = {
      convBypassAllZero: seg1.every((s) => s.pitchLawMode === 0),
      retractingTicksBypassed: retracting.length,
      retractingAllZero: retracting.every((s) => s.pitchLawMode === 0),
    };

    expect(seg0.every((s) => s.useExternalCommand && s.ownsPitchTrim && s.pitchLawMode === 1)).toBe(true);
    expect(seg1.every((s) => !s.useExternalCommand && !s.ownsPitchTrim && s.pitchLawMode === 0)).toBe(true);
    // While stovl-pos-norm is still retracting (> 0), external pitch stays bypassed.
    expect(retracting.length).toBeGreaterThan(0);
    expect(retracting.every((s) => !s.useExternalCommand && !s.ownsPitchTrim && s.pitchLawMode === 0)).toBe(true);
  });
});

describe("F-35B selectable Legacy mode parity", () => {
  it.each(ENGINE_MODEL_IDS)(
    "keeps Legacy selectable with fcs/pitch-law-mode = 0 and matches Legacy baseline (%s)",
    async (engineModel: EngineModelId) => {
      // Legacy with autoPitchTrim OFF: prompt nose-down response.
      const legacyClean = await runF35bPitchFixture({
        engineModel,
        airspeedKts: 650,
        altFt: 10_000,
        throttle: 1.0,
        physicsHz: 60,
        controlLaw: "auto",
        pitchMode: "legacy",
        autoPitchTrim: false,
        inputDevice: "gamepad",
        segments: REPRODUCED_LEGACY_PUSH_SEGMENTS,
      });

      expect(legacyClean.atPushPlus05s!.useExternalCommand).toBe(false);
      expect(legacyClean.atPushPlus05s!.ownsPitchTrim).toBe(false);
      expect(legacyClean.atPushPlus05s!.pitchLawMode).toBe(0);
      expect(legacyClean.delayToPositiveLimiterSec!).toBeLessThanOrEqual(0.05);
      expect(legacyClean.delayToBelow1gSec!).toBeLessThan(0.35);
      expect(legacyClean.firstBlockedPushSample).toBeNull();

      // Legacy with autoPitchTrim ON: still reproduces the original Legacy trim-windup signature.
      const legacyAutoTrim = await runF35bPitchFixture({
        engineModel,
        airspeedKts: 650,
        altFt: 10_000,
        throttle: 1.0,
        physicsHz: 60,
        controlLaw: "auto",
        pitchMode: "legacy",
        autoPitchTrim: true,
        inputDevice: "gamepad",
        segments: REPRODUCED_LEGACY_PUSH_SEGMENTS,
      });

      recordedResults[`legacy_parity_${engineModel}`] = {
        engineModel,
        trimOffDelayToPositiveLimiterSec: legacyClean.delayToPositiveLimiterSec,
        trimOffDelayToBelow1gSec: legacyClean.delayToBelow1gSec,
        trimOnPushStartTrimNorm: round(legacyAutoTrim.pushStartSample.pitchTrimCmdNorm, 4),
        trimOnDelayToPositiveLimiterSec: legacyAutoTrim.delayToPositiveLimiterSec,
      };

      expect(legacyAutoTrim.pushStartSample.pitchLawMode).toBe(0);
      expect(legacyAutoTrim.pushStartSample.pitchTrimCmdNorm).toBeLessThan(-0.85);
      expect(legacyAutoTrim.firstBlockedPushSample).not.toBeNull();
      expect(legacyAutoTrim.delayToPositiveLimiterSec!).toBeGreaterThan(1.0);
    },
  );
});
