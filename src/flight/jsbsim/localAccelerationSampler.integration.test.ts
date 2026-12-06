import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSBSimSdk } from "@felipegalind0/jsbsim";
import { wasmBinaryUrl, wasmModuleUrl } from "@felipegalind0/jsbsim/wasm";
import { PILOT_NORMAL_ACCELERATION, readPilotG } from "@0sfs/g-forces/gForce";
import { setExternalFuelTankAttached } from "@0sfs/fuel/externalFuelTanks";
import { afterEach, describe, expect, it } from "vitest";
import { bootstrapAircraft } from "./bootstrapC172";
import { resolveAircraftDataFiles } from "./hydrateJsbsimData";
import {
  compareLocalAccelerationToVelocityChange,
  createJsbsimLocalAccelerationSampler,
  createJsbsimLocalVelocitySampler,
  readJsbsimLocalAcceleration,
  type JsbsimLocalAccelerationSdk,
  type LocalAccelerationSample,
} from "./localAccelerationSampler";
import { physicsStepSeconds, type PhysicsHz } from "../physics/physicsRate";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const instances: JSBSimSdk[] = [];

afterEach(() => {
  for (const sdk of instances.splice(0)) sdk.destroy();
});

async function createAirborneF35B(
  physicsHz: PhysicsHz = 60,
  options: { altFt?: number; airspeedKts?: number; throttleNorm?: number } = {},
): Promise<JSBSimSdk> {
  const sdk = await JSBSimSdk.create({
    moduleUrl: wasmModuleUrl,
    wasmUrl: wasmBinaryUrl,
    persistence: { enabled: false },
    log: { console: false, stripAnsi: true },
  });
  instances.push(sdk);
  const dataRoot = resolve(process.cwd(), "public/jsbsim-data");
  const manifest = JSON.parse(readFileSync(resolve(dataRoot, "manifest.json"), "utf8")) as {
    files: string[];
  };
  for (const file of resolveAircraftDataFiles(manifest, "f-35b")) {
    sdk.writeDataFile(file, readFileSync(resolve(dataRoot, file), "utf8"));
  }
  await bootstrapAircraft(sdk, "f-35b", physicsHz, {
    altFt: options.altFt ?? 10_000,
    airspeedKts: options.airspeedKts ?? 380,
    throttleNorm: options.throttleNorm ?? 0.72,
    holdDown: false,
  });
  for (const index of [2, 3]) setExternalFuelTankAttached(sdk, "f-35b", index, false);
  // Step one tick after IC so FGAuxiliary / FGAccelerations reflect live flight forces.
  expect(sdk.run()).toBe(true);
  return sdk;
}

/**
 * Steps `windowSteps` accepted physics ticks while collecting post-step
 * `LocalAccelerationSample`s and cross-checks the mean sampled net NED
 * acceleration against `(vEnd - vStart) / (windowSteps * dt)`.
 *
 * Note on JSBSim step order (`FGFDMExec.h`): `ePropagate` integrates velocity
 * using `eAccelerations` from the previous step, and `eAuxiliary` computes
 * `Nx, Ny, Nz` from that same `vBodyAccel` before `eAccelerations` refreshes it
 * for the next step. Thus each post-step sample aligns directly with the
 * velocity increment produced during that step.
 */
function measureWindowCrossCheck(
  sdk: JSBSimSdk,
  accelSampler: ReturnType<typeof createJsbsimLocalAccelerationSampler>,
  velSampler: ReturnType<typeof createJsbsimLocalVelocitySampler>,
  dt: number,
  windowSteps: number,
  onBeforeStep?: () => void,
) {
  const vStart = velSampler.read();
  expect(vStart).not.toBeNull();
  let sumN = 0;
  let sumE = 0;
  let sumD = 0;
  let lastSample: LocalAccelerationSample | null = null;

  for (let i = 0; i < windowSteps; i += 1) {
    onBeforeStep?.();
    expect(sdk.run()).toBe(true);
    const reading = accelSampler.read();
    expect(reading.available).toBe(true);
    if (!reading.available) throw new Error("Expected available reading");
    lastSample = reading.sample;
    sumN += reading.sample.netNedMps2[0];
    sumE += reading.sample.netNedMps2[1];
    sumD += reading.sample.netNedMps2[2];
  }

  const vEnd = velSampler.read();
  expect(vEnd).not.toBeNull();
  const meanSample: LocalAccelerationSample = {
    ...lastSample!,
    netNedMps2: [sumN / windowSteps, sumE / windowSteps, sumD / windowSteps],
  };
  const comparison = compareLocalAccelerationToVelocityChange(
    vStart!,
    vEnd!,
    windowSteps * dt,
    meanSample,
  );
  expect(comparison).not.toBeNull();
  return { lastSample: lastSample!, comparison: comparison! };
}

describe("JSBSim WASM CG local-acceleration sampler", () => {
  it("matches local NED velocity change in level steady flight, upward pull, and downward push", async () => {
    const hz: PhysicsHz = 60;
    const dt = physicsStepSeconds(hz);
    const sdk = await createAirborneF35B(hz, { altFt: 10_000, airspeedKts: 380, throttleNorm: 0.72 });
    const accelSampler = createJsbsimLocalAccelerationSampler(sdk);
    const velSampler = createJsbsimLocalVelocitySampler(sdk);

    try {
      // 1. Settle near level steady flight (direct surfaces holding target Nz upright).
      sdk.setPropertyValue("fcs/control-law-mode", 1);
      let trimElev = -0.02;
      const holdNzUpright = (targetNz: number) => () => {
        const nz = sdk.getPropertyValue("accelerations/Nz");
        const q = sdk.getPropertyValue("velocities/q-rad_sec");
        const phi = sdk.getPropertyValue("attitude/phi-rad");
        const p = sdk.getPropertyValue("velocities/p-rad_sec");
        trimElev = Math.max(-0.5, Math.min(0.5, trimElev - 0.15 * (targetNz - nz) * dt));
        const elevCmd = trimElev - 0.12 * (targetNz - nz) + 0.35 * q;
        sdk.setPropertyValue("fcs/elevator-cmd-norm", Math.max(-1, Math.min(1, elevCmd)));
        sdk.setPropertyValue("fcs/aileron-cmd-norm", Math.max(-1, Math.min(1, -1.5 * phi - 0.6 * p)));
        sdk.setPropertyValue("fcs/rudder-cmd-norm", 0);
      };

      const holdLevel = holdNzUpright(1.0);
      for (let i = 0; i < 180; i += 1) {
        holdLevel();
        expect(sdk.run()).toBe(true);
      }

      const level = measureWindowCrossCheck(sdk, accelSampler, velSampler, dt, 10, holdLevel);
      expect(Math.abs(level.lastSample.verticalG)).toBeLessThan(0.08);
      expect(level.lastSample.horizontalG).toBeLessThan(0.25);
      // Residual vs delta(v_NED)/dt is solely rotating/curved-earth terms (~<= 0.01 g).
      expect(Math.abs(level.comparison.verticalDiffG)).toBeLessThan(0.02);
      expect(Math.abs(level.comparison.horizontalDiffG)).toBeLessThan(0.02);

      // 2. Sustained upward acceleration (~2.5 g normal -> ~+1.5 g net vertical).
      const holdPull = holdNzUpright(2.5);
      for (let i = 0; i < 45; i += 1) {
        holdPull();
        expect(sdk.run()).toBe(true);
      }
      const pull = measureWindowCrossCheck(sdk, accelSampler, velSampler, dt, 10, holdPull);
      expect(pull.lastSample.verticalG).toBeGreaterThan(0.8);
      expect(pull.comparison.velocityVerticalG).toBeGreaterThan(0.8);
      expect(Math.abs(pull.comparison.verticalDiffG)).toBeLessThan(0.02);
      expect(Math.abs(pull.comparison.horizontalDiffG)).toBeLessThan(0.02);

      // 3. Sustained downward acceleration (~-0.5 g normal -> ~-1.5 g net vertical).
      const holdPush = holdNzUpright(-0.5);
      for (let i = 0; i < 60; i += 1) {
        holdPush();
        expect(sdk.run()).toBe(true);
      }
      const push = measureWindowCrossCheck(sdk, accelSampler, velSampler, dt, 10, holdPush);
      expect(push.lastSample.verticalG).toBeLessThan(-0.8);
      expect(push.comparison.velocityVerticalG).toBeLessThan(-0.8);
      expect(Math.abs(push.comparison.verticalDiffG)).toBeLessThan(0.02);
      expect(Math.abs(push.comparison.horizontalDiffG)).toBeLessThan(0.02);
    } finally {
      accelSampler.dispose();
      velSampler.dispose();
    }
  });

  it("measures near 0 vertical and ~1.73 g horizontal in a coordinated 60-degree bank at ~2 g normal", async () => {
    const hz: PhysicsHz = 60;
    const dt = physicsStepSeconds(hz);
    const sdk = await createAirborneF35B(hz, { altFt: 10_000, airspeedKts: 420, throttleNorm: 0.92 });
    const accelSampler = createJsbsimLocalAccelerationSampler(sdk);
    const velSampler = createJsbsimLocalVelocitySampler(sdk);

    try {
      // Direct surfaces with cascaded roll-rate hold to 60° bank + 2 g level turn.
      sdk.setPropertyValue("fcs/control-law-mode", 1);
      const targetBankRad = 60 * DEG_TO_RAD;
      let elevIntegral = -0.05;
      let ailIntegral = 0;

      const hold60DegTurn = () => {
        const phi = sdk.getPropertyValue("attitude/phi-rad");
        const theta = sdk.getPropertyValue("attitude/theta-rad");
        const p = sdk.getPropertyValue("velocities/p-rad_sec");
        const q = sdk.getPropertyValue("velocities/q-rad_sec");
        const beta = sdk.getPropertyValue("aero/beta-rad");
        const r = sdk.getPropertyValue("velocities/r-rad_sec");
        const nz = sdk.getPropertyValue("accelerations/Nz");
        const vDown = sdk.getPropertyValue("velocities/v-down-fps");

        const targetNz = 1 / Math.max(0.45, Math.cos(phi) * Math.max(0.6, Math.cos(theta))) + 0.01 * vDown;
        const nzErr = targetNz - nz;
        elevIntegral = Math.max(-0.6, Math.min(0.4, elevIntegral - 0.18 * nzErr * dt));
        const elevCmd = elevIntegral - 0.14 * nzErr + 0.35 * q;

        const bankErr = targetBankRad - phi;
        const targetP = Math.max(-0.7, Math.min(0.7, 2.0 * bankErr));
        const pErr = targetP - p;
        ailIntegral = Math.max(-0.4, Math.min(0.4, ailIntegral + 0.8 * pErr * dt));
        const ailCmd = ailIntegral + 0.35 * pErr;
        const rudCmd = -1.5 * beta - 0.15 * r;

        sdk.setPropertyValue("fcs/elevator-cmd-norm", Math.max(-1, Math.min(1, elevCmd)));
        sdk.setPropertyValue("fcs/aileron-cmd-norm", Math.max(-1, Math.min(1, ailCmd)));
        sdk.setPropertyValue("fcs/rudder-cmd-norm", Math.max(-1, Math.min(1, rudCmd)));
      };

      for (let i = 0; i < 360; i += 1) {
        hold60DegTurn();
        expect(sdk.run()).toBe(true);
      }

      const banked = measureWindowCrossCheck(sdk, accelSampler, velSampler, dt, 10, hold60DegTurn);
      const bankDeg = banked.lastSample.attitudeRad[0] * RAD_TO_DEG;
      const nzCg = sdk.getPropertyValue("accelerations/Nz");

      expect(bankDeg).toBeGreaterThan(58);
      expect(bankDeg).toBeLessThan(62);
      expect(nzCg).toBeGreaterThan(1.9);
      expect(nzCg).toBeLessThan(2.15);

      // Net vertical acceleration near 0; horizontal acceleration magnitude near sqrt(3) ≈ 1.732 g.
      expect(Math.abs(banked.lastSample.verticalG)).toBeLessThan(0.12);
      expect(banked.lastSample.horizontalG).toBeGreaterThan(1.62);
      expect(banked.lastSample.horizontalG).toBeLessThan(1.85);

      // Cross-check against actual JSBSim local NED velocity change!
      expect(Math.abs(banked.comparison.verticalDiffG)).toBeLessThan(0.02);
      expect(Math.abs(banked.comparison.horizontalDiffG)).toBeLessThan(0.02);
      expect(banked.comparison.velocityHorizontalG).toBeGreaterThan(1.62);
      expect(banked.comparison.velocityHorizontalG).toBeLessThan(1.85);
    } finally {
      accelSampler.dispose();
      velSampler.dispose();
    }
  });

  it("keeps Pilot G on the existing seat-sensor path separate from CG acceleration", async () => {
    const sdk = await createAirborneF35B(60, { altFt: 10_000, airspeedKts: 380, throttleNorm: 0.72 });
    sdk.setPropertyValue("fcs/control-law-mode", 1);
    // Sharp elevator step creates pitch angular acceleration qdot, separating pilot eyepoint G from CG Nz.
    sdk.setPropertyValue("fcs/elevator-cmd-norm", -0.8);
    expect(sdk.run()).toBe(true);
    expect(sdk.run()).toBe(true);

    const pilotG = readPilotG(sdk);
    const rawSeatZ = sdk.getPropertyValue(PILOT_NORMAL_ACCELERATION);
    const cgNz = sdk.getPropertyValue("accelerations/Nz");
    expect(pilotG).toBeCloseTo(-rawSeatZ, 12);
    expect(Math.abs(pilotG - cgNz)).toBeGreaterThan(0.01);
  });

  it("treats missing properties on a partial SDK as unavailable rather than zero", () => {
    const partialSdk: JsbsimLocalAccelerationSdk = {
      getPropertyValue: () => 0,
      getPropertyCatalog: () => ["accelerations/Nx (R)", "accelerations/Ny (R)"],
    };
    const reading = readJsbsimLocalAcceleration(partialSdk);
    expect(reading.available).toBe(false);
    if (!reading.available) {
      expect(reading.reason).toBe("missing-properties");
      expect(reading.missingProperties).toContain("accelerations/Nz");
      expect(reading.missingProperties).toContain("accelerations/gravity-ft_sec2");
      expect(reading.sample).toBeNull();
    }
  });
});
