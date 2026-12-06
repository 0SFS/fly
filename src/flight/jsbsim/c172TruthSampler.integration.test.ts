import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSBSimSdk } from "@felipegalind0/jsbsim";
import { wasmBinaryUrl, wasmModuleUrl } from "@felipegalind0/jsbsim/wasm";
import type { SurfaceHit, SurfaceQuery } from "foss-earth/runtime";
import { createTerrainContact } from "@0sfs/ground-contact/terrainContact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAcceptedStepHost, HARD_GROUND_IMPACT_FAULT } from "../physics/acceptedStepHost";
import {
  C172_WING_LEVEL_INITIAL_STATE,
  C172_WING_LEVEL_OUTPUT_PORTS,
  C172_WING_LEVEL_PROFILE_ID,
  type WingLevelControllerState,
} from "../physics/controllerStepFixture";
import { createControllerStepSession } from "../physics/controllerStepSession";
import { physicsStepSeconds, type PhysicsHz } from "../physics/physicsRate";
import { CONTROLLER_CONTRACT_VERSION } from "../physics/stepContract";
import { bootstrapC172p } from "./bootstrapC172";
import {
  C172_PILOT_SENSOR_LOCATION_IN,
  C172_TRUTH_REQUIRED_PROPERTIES,
  createC172ControllerSampler,
  createC172TruthSampler,
  formatSitlJsonTruthFrame,
  geodeticToLocalNedMeters,
  MissingRequiredPropertiesError,
  NonFinitePropertyError,
  readAutopilotTruth,
  toSitlJsonTruthPayload,
  validateRequiredProperties,
  wrapLongitudeDeltaDeg,
  type PropertyProbeSdk,
} from "./c172TruthSampler";
import { getFdmProfile } from "./fdmProfiles";
import { resolveAircraftDataFiles } from "./hydrateJsbsimData";

const METERS_PER_FOOT = 0.3048;
const KNOTS_TO_MPS = 0.514444;
const instances: JSBSimSdk[] = [];

afterEach(() => {
  for (const sdk of instances.splice(0)) sdk.destroy();
});

async function createHydratedC172(): Promise<JSBSimSdk> {
  const sdk = await JSBSimSdk.create({
    moduleUrl: wasmModuleUrl,
    wasmUrl: wasmBinaryUrl,
    persistence: { enabled: false },
    log: { console: false, stripAnsi: true },
  });
  instances.push(sdk);
  const dataRoot = resolve(process.cwd(), "public/jsbsim-data");
  const manifest = JSON.parse(readFileSync(resolve(dataRoot, "manifest.json"), "utf8")) as { files: string[] };
  for (const file of resolveAircraftDataFiles(manifest, "cessna-172")) {
    sdk.writeDataFile(file, readFileSync(resolve(dataRoot, file), "utf8"));
  }
  return sdk;
}

async function setupGroundC172(
  physicsHz: PhysicsHz,
  groundMeters = 300,
  latDeg = 34,
  lonDeg = -118.3,
): Promise<JSBSimSdk> {
  const sdk = await createHydratedC172();
  sdk.configurePaths({ rootDir: "/runtime", aircraftPath: "aircraft", enginePath: "engine", systemsPath: "systems" });
  expect(sdk.loadModel("c172p")).toBe(true);
  sdk.setDt(physicsStepSeconds(physicsHz));
  const stance = getFdmProfile("cessna-172").stance;
  for (const [property, value] of Object.entries({
    "ic/lat-geod-deg": latDeg,
    "ic/long-gc-deg": lonDeg,
    "ic/h-sl-ft": (groundMeters + stance.staticMeters) / METERS_PER_FOOT,
    "ic/terrain-elevation-ft": groundMeters / METERS_PER_FOOT,
    "ic/psi-true-deg": 0,
    "ic/theta-deg": 2.48,
    "ic/phi-deg": 0,
    "ic/vc-kts": 0,
    "fcs/mixture-cmd-norm": 0,
    "fcs/throttle-cmd-norm": 0,
  })) {
    sdk.setPropertyValue(property, value);
  }
  expect(sdk.runIc()).toBe(true);
  return sdk;
}

describe("required-property validation and geodetic math", () => {
  it("fails explicitly on missing required properties instead of treating them as zero", () => {
    const partialSdk: PropertyProbeSdk = {
      getPropertyValue: () => 0,
      getPropertyCatalog: () => ["position/lat-geod-deg (RW)", "position/long-gc-deg (RW)"],
      createPropertyBatch: (paths => ({
        paths,
        missing: paths.filter(p => p !== "position/lat-geod-deg" && p !== "position/long-gc-deg"),
        dispose: vi.fn(),
        read: vi.fn(),
      })) as unknown as NonNullable<PropertyProbeSdk["createPropertyBatch"]>,
    };

    expect(() => createC172TruthSampler(partialSdk)).toThrow(MissingRequiredPropertiesError);
    try {
      validateRequiredProperties(partialSdk, C172_TRUTH_REQUIRED_PROPERTIES, "test");
    } catch (error) {
      expect(error).toBeInstanceOf(MissingRequiredPropertiesError);
      expect((error as MissingRequiredPropertiesError).missing).toContain("velocities/ve-fps");
      expect((error as MissingRequiredPropertiesError).missing).toContain("accelerations/a-pilot-z-ft_sec2");
    }
  });

  it("throws NonFinitePropertyError if any required property reads NaN or Infinity", () => {
    const values = new Map<string, number>(C172_TRUTH_REQUIRED_PROPERTIES.map(path => [path, 0]));
    values.set("position/lat-geod-deg", 34);
    values.set("position/long-gc-deg", -118.3);
    values.set("position/h-sl-ft", 1000);
    const fakeSdk: PropertyProbeSdk = {
      getPropertyValue: path => values.get(path) ?? 0,
      getPropertyCatalog: () => C172_TRUTH_REQUIRED_PROPERTIES.map(p => `${p} (R)`),
      getSimTime: () => 0,
    };
    const sampler = createC172TruthSampler(fakeSdk);
    values.set("velocities/ve-fps", Number.NaN);
    expect(() => sampler.read({ step: 1, dtSec: 1 / 60 })).toThrow(NonFinitePropertyError);
    sampler.dispose();
  });

  it("handles antimeridian (dateline) wrapping and nonzero origin elevation in local NED", () => {
    expect(wrapLongitudeDeltaDeg(-359.98)).toBeCloseTo(0.02, 12);
    expect(wrapLongitudeDeltaDeg(359.98)).toBeCloseTo(-0.02, 12);

    const origin = { latDeg: 0, lonDeg: 179.999, altMeters: 1500 };
    const eastAcrossDateline = geodeticToLocalNedMeters(origin, {
      latDeg: 0,
      lonDeg: -179.999,
      altMeters: 1550,
    });
    // +0.002° East at equator ≈ +222.6 m; 50 m climb -> down = -50 m.
    expect(eastAcrossDateline[0]).toBeCloseTo(0, 9);
    expect(eastAcrossDateline[1]).toBeGreaterThan(220);
    expect(eastAcrossDateline[1]).toBeLessThan(225);
    expect(eastAcrossDateline[2]).toBeCloseTo(-50, 9);

    const westOrigin = { latDeg: 0, lonDeg: -179.999, altMeters: 1500 };
    const westAcrossDateline = geodeticToLocalNedMeters(westOrigin, {
      latDeg: 0,
      lonDeg: 179.999,
      altMeters: 1470,
    });
    expect(westAcrossDateline[1]).toBeLessThan(-220);
    expect(westAcrossDateline[2]).toBeCloseTo(30, 9);
  });

  it("omits unavailable optional controller surface signals rather than fabricating zero", () => {
    const props = new Map<string, number>([
      ["attitude/phi-rad", 0.15],
      ["velocities/p-rad_sec", -0.05],
      ["fcs/aileron-cmd-norm", 0],
    ]);
    const sdk: PropertyProbeSdk = {
      getPropertyValue: p => props.get(p) ?? 0,
      getPropertyCatalog: () => ["attitude/phi-rad (R)", "velocities/p-rad_sec (R)", "fcs/aileron-cmd-norm (RW)"],
    };
    const sampler = createC172ControllerSampler(sdk);
    const sample = sampler.readPreStepSample(
      { version: 1, generation: 1, step: 0, simTimeSec: 0, dtSec: 1 / 60 },
      0.1,
    );
    expect(sample.signals["attitude.bankRad"]!.value).toBeCloseTo(0.15, 12);
    expect(sample.signals["body.rollRateRadS"]!.value).toBeCloseTo(-0.05, 12);
    expect(sample.signals["pilot.roll"]!.value).toBeCloseTo(0.1, 12);
    expect("surface.leftAileronNorm" in sample.signals).toBe(false);
    expect("surface.rightAileronNorm" in sample.signals).toBe(false);
    sampler.dispose();
  });
});

describe("C172P real-WASM truth sampling and step contract", () => {
  it.each([60, 120] as const)(
    "proves authoritative time/dt and detects native clock reset at %i Hz",
    async physicsHz => {
      const sdk = await createHydratedC172();
      await bootstrapC172p(sdk, physicsHz, { latDeg: 34, lonDeg: -118.3, altFt: 5000, headingDeg: 0, airspeedKts: 90 });
      const dt = physicsStepSeconds(physicsHz);
      expect(sdk.getDeltaT()).toBeCloseTo(dt, 15);

      const host = createAcceptedStepHost(sdk, undefined, { physicsHz, initialDriver: "external" });
      const sampler = createC172TruthSampler(sdk);
      try {
        const t0 = sampler.read(host.getToken());
        expect(t0.timestamp).toBe(0);
        expect(t0.clockDiscontinuity).toBe(false);
        expect(t0.geographic.latGeodDeg).toBeCloseTo(34, 6);
        expect(t0.geographic.lonGcDeg).toBeCloseTo(-118.3, 6);
        expect(t0.positionNedMeters).toEqual([0, 0, 0]);

        for (let i = 0; i < physicsHz / 2; i += 1) {
          const stepRes = host.step(() => true, { driver: "external" });
          expect(stepRes.kind).toBe("advanced");
        }
        const tHalf = sampler.read(host.getToken());
        expect(tHalf.step).toBe(physicsHz / 2);
        expect(tHalf.timestamp).toBeCloseTo(0.5, 12);
        expect(tHalf.nativeTimeDeltaSec).toBeCloseTo(0.5, 9);
        expect(tHalf.clockDiscontinuity).toBe(false);

        // Simulate an unannounced JSBSim resetToInitialConditions(2) rewinding native sim-time.
        sdk.resetToInitialConditions(2);
        const afterRewind = sampler.read(host.getToken());
        expect(afterRewind.clockDiscontinuity).toBe(true);

        const nextStep = host.step(() => true, { driver: "external" });
        expect(nextStep.kind).toBe("discontinuity");
        if (nextStep.kind === "discontinuity") {
          expect(nextStep.cause).toBe("native-clock-discontinuity");
          expect(nextStep.token.generation).toBe(2);
          expect(nextStep.token.step).toBe(0);
        }
      } finally {
        sampler.dispose();
      }
    },
  );

  it("proves FRD accelerometer and gyro signs with real WASM (stationary, thrust, roll, pitch, yaw)", async () => {
    // 1. Stationary on gear at 120 Hz with terrain contact: accel_body Z ≈ -9.81 m/s² (FRD).
    expect(C172_PILOT_SENSOR_LOCATION_IN).toEqual({ x: 37, y: 0, z: 48 });
    const groundSdk = await setupGroundC172(120, 300, 34, -118.3);
    const surface: SurfaceQuery = {
      raycast: () => null,
      sample: () => ({ heightMeters: 300, revision: 0, quality: 15 } as SurfaceHit),
    };
    const contact = createTerrainContact(groundSdk, surface, getFdmProfile("cessna-172").stance);
    const groundHost = createAcceptedStepHost(groundSdk, undefined, { physicsHz: 120, initialDriver: "external" });
    const groundSampler = createC172TruthSampler(groundSdk);
    try {
      for (let i = 0; i < 360; i += 1) {
        const res = groundHost.step(() => contact.update(), { driver: "external", inputResetPolicy: "snap-and-continue" });
        expect(res.kind).toBe("advanced");
      }
      const stationary = groundSampler.read(groundHost.getToken());
      expect(stationary.clockDiscontinuity).toBe(false);
      // Standing upright on level ground: upward normal reaction -> negative Down specific force ≈ -9.81 m/s².
      expect(stationary.accelBodyFrdMps2[2]).toBeCloseTo(-9.81, 0);
      expect(stationary.accelBodyFrdMps2[2]).toBeLessThan(-9.3);
      expect(stationary.accelBodyFrdMps2[2]).toBeGreaterThan(-10.3);
      expect(Math.abs(stationary.accelBodyFrdMps2[1])).toBeLessThan(0.2);
      expect(stationary.airspeedEasMps).toBeLessThan(0.5);
      // Verify LF-bracketed SITL JSON frame serialization.
      const wire = formatSitlJsonTruthFrame(stationary);
      expect(wire.startsWith("\n")).toBe(true);
      expect(wire.endsWith("\n")).toBe(true);
      expect(JSON.parse(wire.trim())).toEqual(toSitlJsonTruthPayload(stationary));
    } finally {
      groundSampler.dispose();
    }

    // 2. Roll right (+aileron -> +p, +rollRad).
    const rollSdk = await createHydratedC172();
    await bootstrapC172p(rollSdk, 60, { altFt: 5000, headingDeg: 0, airspeedKts: 95 });
    const rollHost = createAcceptedStepHost(rollSdk, undefined, { physicsHz: 60, initialDriver: "external" });
    const rollSampler = createC172TruthSampler(rollSdk);
    try {
      for (let i = 0; i < 15; i += 1) {
        rollHost.step(() => { rollSdk.setPropertyValue("fcs/aileron-cmd-norm", 0.5); return true; }, { driver: "external" });
      }
      const truth = rollSampler.read(rollHost.getToken());
      expect(truth.gyroFrdRadS[0]).toBeGreaterThan(0.1);
      expect(truth.attitudeRad[0]).toBeGreaterThan(0.02);
    } finally {
      rollSampler.dispose();
    }

    // 3. Pitch up (-elevator pull -> +q, +pitchRad, stronger negative az).
    const pitchSdk = await createHydratedC172();
    await bootstrapC172p(pitchSdk, 60, { altFt: 5000, headingDeg: 0, airspeedKts: 95 });
    const pitchHost = createAcceptedStepHost(pitchSdk, undefined, { physicsHz: 60, initialDriver: "external" });
    const pitchSampler = createC172TruthSampler(pitchSdk);
    try {
      for (let i = 0; i < 15; i += 1) {
        pitchHost.step(() => { pitchSdk.setPropertyValue("fcs/elevator-cmd-norm", -0.5); return true; }, { driver: "external" });
      }
      const truth = pitchSampler.read(pitchHost.getToken());
      expect(truth.gyroFrdRadS[1]).toBeGreaterThan(0.2);
      expect(truth.attitudeRad[1]).toBeGreaterThan(0.05);
      expect(truth.accelBodyFrdMps2[2]).toBeLessThan(-15);
    } finally {
      pitchSampler.dispose();
    }

    // 4. Yaw right (-rudder direct JSBSim -> +r, +yawRad).
    const yawSdk = await createHydratedC172();
    await bootstrapC172p(yawSdk, 60, { altFt: 5000, headingDeg: 0, airspeedKts: 95 });
    const yawHost = createAcceptedStepHost(yawSdk, undefined, { physicsHz: 60, initialDriver: "external" });
    const yawSampler = createC172TruthSampler(yawSdk);
    try {
      for (let i = 0; i < 15; i += 1) {
        yawHost.step(() => { yawSdk.setPropertyValue("fcs/rudder-cmd-norm", -0.5); return true; }, { driver: "external" });
      }
      const truth = yawSampler.read(yawHost.getToken());
      expect(truth.gyroFrdRadS[2]).toBeGreaterThan(0.03);
      expect(truth.attitudeRad[2]).toBeGreaterThan(0.005);
    } finally {
      yawSampler.dispose();
    }

    // 5. Forward thrust acceleration (+ax in FRD): engine-off drag (< 0) vs full-power thrust (> +1 m/s²) at identical initial pose.
    const measureAx = async (engineRunning: boolean, throttleNorm: number): Promise<number> => {
      const sdk = await createHydratedC172();
      await bootstrapC172p(sdk, 60, { altFt: 5000, headingDeg: 0, airspeedKts: 70, engineRunning, throttleNorm });
      const host = createAcceptedStepHost(sdk, undefined, { physicsHz: 60, initialDriver: "external" });
      const sampler = createC172TruthSampler(sdk);
      try {
        host.step(() => true, { driver: "external" });
        return sampler.read(host.getToken()).accelBodyFrdMps2[0];
      } finally {
        sampler.dispose();
      }
    };
    const dragAx = await measureAx(false, 0);
    const fullThrustAx = await measureAx(true, 1);
    expect(dragAx).toBeLessThan(0);
    expect(fullThrustAx).toBeGreaterThan(1.0);
    expect(fullThrustAx - dragAx).toBeGreaterThan(1.5);
  });

  it("proves North, East, Down displacements and velocity-integrated consistency with nonzero origin elevation", async () => {
    const dt = physicsStepSeconds(60);

    // Heading 0° (North), nonzero origin altitude (~1524 m = 5000 ft).
    {
      const sdk = await createHydratedC172();
      await bootstrapC172p(sdk, 60, { latDeg: 34, lonDeg: -118.3, altFt: 5000, headingDeg: 0, airspeedKts: 90 });
      const host = createAcceptedStepHost(sdk, undefined, { physicsHz: 60, initialDriver: "external" });
      const sampler = createC172TruthSampler(sdk);
      try {
        let intN = 0;
        let intE = 0;
        let intD = 0;
        for (let i = 0; i < 60; i += 1) {
          host.step(() => true, { driver: "external" });
          const t = sampler.read(host.getToken());
          intN += t.velocityNedMps[0] * dt;
          intE += t.velocityNedMps[1] * dt;
          intD += t.velocityNedMps[2] * dt;
        }
        const end = sampler.read(host.getToken());
        expect(end.origin.altMeters).toBeCloseTo(5000 * METERS_PER_FOOT, 1);
        expect(end.positionNedMeters[0]).toBeGreaterThan(40);
        expect(Math.abs(end.positionNedMeters[1])).toBeLessThan(2);
        // Local NED displacement agrees with integrated NED earth velocity.
        expect(end.positionNedMeters[0]).toBeCloseTo(intN, 0);
        expect(end.positionNedMeters[1]).toBeCloseTo(intE, 0);
        expect(end.positionNedMeters[2]).toBeCloseTo(intD, 0);
      } finally {
        sampler.dispose();
      }
    }

    // Heading 90° (East) + climb (-D) vs descent (+D).
    {
      const sdk = await createHydratedC172();
      await bootstrapC172p(sdk, 60, { latDeg: 34, lonDeg: -118.3, altFt: 5000, headingDeg: 90, airspeedKts: 95 });
      const host = createAcceptedStepHost(sdk, undefined, { physicsHz: 60, initialDriver: "external" });
      const sampler = createC172TruthSampler(sdk);
      try {
        let intE = 0;
        for (let i = 0; i < 60; i += 1) {
          host.step(() => { sdk.setPropertyValue("fcs/elevator-cmd-norm", -0.25); return true; }, { driver: "external" });
          intE += sampler.read(host.getToken()).velocityNedMps[1] * dt;
        }
        const climbed = sampler.read(host.getToken());
        expect(climbed.positionNedMeters[1]).toBeGreaterThan(40);
        expect(climbed.positionNedMeters[1]).toBeCloseTo(intE, 0);
        // Climbing -> negative Down displacement and negative vDown!
        expect(climbed.positionNedMeters[2]).toBeLessThan(-3);
        expect(climbed.velocityNedMps[2]).toBeLessThan(-1);

        // One-shot readAutopilotTruth matches the stateful sampler.
        const oneShot = readAutopilotTruth(sdk, {
          origin: sampler.origin,
          step: host.getToken().step,
          dtSec: host.getToken().dtSec,
          generation: host.getToken().generation,
          nativeSimTimeOriginSec: sampler.nativeSimTimeOriginSec,
        });
        expect(oneShot.positionNedMeters).toEqual(climbed.positionNedMeters);
        expect(oneShot.velocityNedMps).toEqual(climbed.velocityNedMps);
        expect(oneShot.airspeedEasMps).toBe(climbed.airspeedEasMps);
      } finally {
        sampler.dispose();
      }
    }

    // Nose down descent (+D).
    {
      const sdk = await createHydratedC172();
      await bootstrapC172p(sdk, 60, { latDeg: 34, lonDeg: -118.3, altFt: 5000, headingDeg: 0, airspeedKts: 95 });
      const host = createAcceptedStepHost(sdk, undefined, { physicsHz: 60, initialDriver: "external" });
      const sampler = createC172TruthSampler(sdk);
      try {
        let intD = 0;
        for (let i = 0; i < 90; i += 1) {
          host.step(() => { sdk.setPropertyValue("fcs/elevator-cmd-norm", 0.3); return true; }, { driver: "external" });
          intD += sampler.read(host.getToken()).velocityNedMps[2] * dt;
        }
        const descended = sampler.read(host.getToken());
        expect(descended.positionNedMeters[2]).toBeGreaterThan(3);
        expect(descended.velocityNedMps[2]).toBeGreaterThan(1);
        expect(descended.positionNedMeters[2]).toBeCloseTo(intD, 0);
      } finally {
        sampler.dispose();
      }
    }
  });

  it("proves airspeed is equivalent airspeed (EAS) in m/s, distinct from knots, TAS, and ground speed", async () => {
    const sdk = await createHydratedC172();
    await bootstrapC172p(sdk, 60, { latDeg: 34, lonDeg: -118.3, altFt: 10_000, headingDeg: 0, airspeedKts: 100 });
    const host = createAcceptedStepHost(sdk, undefined, { physicsHz: 60, initialDriver: "external" });
    const sampler = createC172TruthSampler(sdk);
    try {
      host.step(() => true, { driver: "external" });
      const calm = sampler.read(host.getToken());
      const vcKts = sdk.getPropertyValue("velocities/vc-kts");
      const vtMps = sdk.getPropertyValue("velocities/vt-fps") * METERS_PER_FOOT;

      // EAS in m/s at 10,000 ft & 100 KCAS ≈ 51.36 m/s (not ~100 kt, not ~59.8 m/s TAS).
      expect(calm.airspeedEasMps).toBeCloseTo(vcKts * KNOTS_TO_MPS, 0);
      expect(calm.airspeedEasMps).toBeLessThan(53);
      expect(calm.airspeedEasMps).toBeGreaterThan(49);
      expect(vtMps - calm.airspeedEasMps).toBeGreaterThan(5);

      // Add a 30 fps (~9.14 m/s) tailwind from South (wind-north-fps = +30 -> pushes aircraft North, reducing airspeed vs ground speed).
      sdk.setPropertyValue("atmosphere/wind-north-fps", 30);
      host.step(() => true, { driver: "external" });
      const windy = sampler.read(host.getToken());
      const groundSpeedMps = Math.hypot(windy.velocityNedMps[0], windy.velocityNedMps[1]);
      // Airspeed must drop relative to ground speed when flying with a tailwind (proving air-relative EAS, not ground speed!).
      expect(groundSpeedMps - windy.airspeedEasMps).toBeGreaterThan(12);
    } finally {
      sampler.dispose();
    }
  });

  it("handles unusual step outcomes with real WASM: terrain snap discontinuity, hard ground impact, and fault rollback", async () => {
    // 1. Hard ground impact (penetrating wingtip) -> discontinuity with last valid snapshot retained.
    {
      const sdk = await createHydratedC172();
      sdk.configurePaths({ rootDir: "/runtime", aircraftPath: "aircraft", enginePath: "engine", systemsPath: "systems" });
      sdk.loadModel("c172p");
      sdk.setDt(physicsStepSeconds(120));
      for (const [k, v] of Object.entries({
        "ic/lat-geod-deg": 34, "ic/long-gc-deg": -118.3,
        "ic/h-sl-ft": 302 / METERS_PER_FOOT, "ic/terrain-elevation-ft": 300 / METERS_PER_FOOT,
        "ic/phi-deg": 35, "ic/theta-deg": 0, "ic/vc-kts": 80,
      })) sdk.setPropertyValue(k, v);
      expect(sdk.runIc()).toBe(true);

      const onStep = vi.fn();
      const host = createAcceptedStepHost(sdk, onStep, { physicsHz: 120, initialDriver: "external" });
      const res = host.step(() => true, { driver: "external" });
      expect(res.kind).toBe("discontinuity");
      if (res.kind === "discontinuity") {
        expect(res.cause).toBe("hard-ground-impact");
        expect(res.fault).toBe(HARD_GROUND_IMPACT_FAULT);
        expect(res.impact?.depthMeters).toBeGreaterThan(0.5);
        expect(res.token.generation).toBe(2);
      }
      expect(onStep).not.toHaveBeenCalled();
    }

    // 2. Terrain snap / input-reset discontinuity in single-step mode + fault rollback preserving last valid snapshot.
    {
      const sdk = await createHydratedC172();
      await bootstrapC172p(sdk, 60, { altFt: 5000, airspeedKts: 90 });
      const onStep = vi.fn();
      const host = createAcceptedStepHost(sdk, onStep, { physicsHz: 60, initialDriver: "external" });

      expect(host.step(() => true, { driver: "external" }).kind).toBe("advanced");
      expect(onStep).toHaveBeenCalledTimes(1);

      // Terrain snap / relocation returns "reset" -> external single-step reports discontinuity and bumps generation.
      const snapRes = host.step(() => "reset", { driver: "external" });
      expect(snapRes.kind).toBe("discontinuity");
      if (snapRes.kind === "discontinuity") {
        expect(snapRes.cause).toBe("input-reset");
        expect(snapRes.token.generation).toBe(2);
        expect(snapRes.token.step).toBe(0);
      }
      expect(onStep).toHaveBeenCalledTimes(1);

      // Fault rollback: inject an illegal 600 m jump during run() -> rolled back, discontinuity reported, snapshot preserved!
      const validAltBeforeFault = host.getUiSnapshot().state.altMeters;
      const validSimTimeBeforeFault = sdk.getSimTime();
      const nativeRun = sdk.run.bind(sdk);
      vi.spyOn(sdk, "run").mockImplementationOnce(() => {
        const ok = nativeRun();
        sdk.setPropertyValue("position/h-sl-ft", sdk.getPropertyValue("position/h-sl-ft") + 2000);
        return ok;
      });
      const faultRes = host.step(() => true, { driver: "external" });
      expect(faultRes.kind).toBe("discontinuity");
      if (faultRes.kind === "discontinuity") {
        expect(faultRes.cause).toBe("fault-after-step");
        expect(faultRes.fault).toMatch(/Physics stopped/);
        expect(faultRes.token.generation).toBe(3);
        expect(faultRes.snapshot.altMeters).toBeCloseTo(validAltBeforeFault, 2);
      }
      expect(onStep).toHaveBeenCalledTimes(1);
      expect(sdk.getPropertyValue("position/h-sl-ft") * METERS_PER_FOOT).toBeCloseTo(validAltBeforeFault, 2);
      expect(sdk.getSimTime()).toBeCloseTo(validSimTimeBeforeFault, 9);
      expect(host.getUiSnapshot().state.altMeters).toBeCloseTo(validAltBeforeFault, 2);
    }
  });

  it("samples C172P controller signals from real WASM and reduces right bank with left aileron without UI evaluation", async () => {
    const sdk = await createHydratedC172();
    await bootstrapC172p(sdk, 60, { altFt: 5000, headingDeg: 0, airspeedKts: 90 });
    // Start with a +15° (+0.262 rad) right bank disturbance.
    sdk.setPropertyValue("ic/phi-deg", 15);
    expect(sdk.runIc()).toBe(true);

    const host = createAcceptedStepHost(sdk, undefined, { physicsHz: 60, initialDriver: "external" });
    const controllerSampler = createC172ControllerSampler(sdk);
    const controller = createControllerStepSession<WingLevelControllerState>({
      outputMode: "actuator-request",
      targetProfileId: C172_WING_LEVEL_PROFILE_ID,
      outputPorts: C172_WING_LEVEL_OUTPUT_PORTS,
      initialState: () => ({ ...C172_WING_LEVEL_INITIAL_STATE }),
      evaluate: (sample, state) => {
        const bank = sample.signals["attitude.bankRad"]!.value;
        const rate = sample.signals["body.rollRateRadS"]!.value;
        const aileron = Math.max(-1, Math.min(1, -1.2 * bank - 0.35 * rate));
        return {
          version: CONTROLLER_CONTRACT_VERSION,
          outputMode: "actuator-request",
          targetProfileId: C172_WING_LEVEL_PROFILE_ID,
          token: sample.token,
          generation: sample.generation,
          step: sample.step,
          simTimeSec: sample.simTimeSec,
          dtSec: sample.dtSec,
          outputs: { "actuator.aileron": aileron },
          nextState: {
            bankIntegralRadSec: state.bankIntegralRadSec + bank * sample.dtSec,
            previousBankRad: bank,
          },
        };
      },
    });

    try {
      const initialSample = controllerSampler.readPreStepSample(host.getToken(), 0);
      expect(initialSample.signals["attitude.bankRad"]!.value).toBeGreaterThan(0.2);
      expect("surface.leftAileronNorm" in initialSample.signals).toBe(true);

      const firstEval = controller.evaluateForStep(initialSample);
      expect(firstEval.ok).toBe(true);
      if (firstEval.ok) {
        // Right bank with centered pilot input requests left aileron (< 0).
        expect(firstEval.candidate.outputs["actuator.aileron"]!).toBeLessThan(-0.2);
      }

      // Run 90 accepted steps (1.5 s) closed-loop; UI snapshots interleaved never evaluate controller.
      for (let i = 0; i < 90; i += 1) {
        const sample = i === 0 ? initialSample : controllerSampler.readPreStepSample(host.getToken(), 0);
        const evalRes = i === 0 ? firstEval : controller.evaluateForStep(sample);
        expect(evalRes.ok).toBe(true);
        const stepRes = host.step(() => {
          if (evalRes.ok) sdk.setPropertyValue("fcs/aileron-cmd-norm", evalRes.candidate.outputs["actuator.aileron"]!);
          return true;
        }, { driver: "external" });
        expect(stepRes.kind).toBe("advanced");
        expect(controller.commitIfAccepted(stepRes)).toBe("committed");
        const evalsBeforeUi = controller.getStats().evaluations;
        host.getUiSnapshot();
        expect(controller.getStats().evaluations).toBe(evalsBeforeUi);
      }

      const finalBankRad = controllerSampler.readPreStepSample(host.getToken(), 0).signals["attitude.bankRad"]!.value;
      expect(Math.abs(finalBankRad)).toBeLessThan(0.08);
      expect(controller.getStats().commits).toBe(90);
      expect(controller.getStats().evaluations).toBe(90);
    } finally {
      controllerSampler.dispose();
    }
  });
});
