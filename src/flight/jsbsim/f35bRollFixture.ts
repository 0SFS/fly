import { readFileSync } from "node:fs";
import { JSBSimSdk } from "@felipegalind0/jsbsim";
import { wasmBinaryUrl, wasmModuleUrl } from "@felipegalind0/jsbsim/wasm";
import { applyFlightControls } from "@0sfs/controls/applyFlightControls";
import {
  createAutoTrimState,
  readAutoTrimTuning,
  stepPitchAutoTrim,
  stepRollAutoTrim,
} from "@0sfs/controls/autoTrim";
import type { ControlSurfaceState } from "@0sfs/controls/flightInputManager";
import { DISCONNECTED_ARDUPILOT_STATUS } from "@0sfs/autopilot/ardupilotStatus";
import {
  createControlArbiterState,
  setArbiterEngaged,
  stepControlArbiter,
  type AxisOwner,
} from "@0sfs/autopilot/controlArbiter";
import type { AutopilotSettingsV1 } from "@0sfs/autopilot/autopilotSettings";
import { flightParameterDefaults } from "../settings/flightParameters";
import { getFdmProfile, type EngineModelId, type FlightControlLawMode } from "./fdmProfiles";
import { resolveAircraftDataFiles } from "./hydrateJsbsimData";

const RAD2DEG = 180 / Math.PI;

export interface F35bRollFixtureOptions {
  /** Engine model variant: coupled F135 plant ("plant") or empirical tables ("empirical"). */
  engineModel?: EngineModelId;
  /** Initial calibrated airspeed in knots (default: 650). */
  airspeedKts?: number;
  /** Initial altitude MSL in feet (default: 10000). */
  altFt?: number;
  /** Initial true heading in degrees (default: 0). */
  headingDeg?: number;
  /** Constant pilot throttle command [0..1] (default: 1.0). */
  throttle?: number;
  /** Physics integration rate in Hz (default: 60). */
  physicsHz?: number;
  /** Duration in simulated seconds (default: 15). */
  seconds?: number;
  /** Control law selector: "auto" | "manual" | "fly-by-wire" (default: "auto"). */
  controlLaw?: FlightControlLawMode;
  /** Engage built-in autopilot on roll/pitch/yaw (default: false). */
  autopilotEngaged?: boolean;
  /** Enable HUD pitch/roll auto-trim assists (default: true). */
  autoPitchTrim?: boolean;
  autoRollTrim?: boolean;
  /**
   * Synthetic disturbances for R2 testing (kept distinct from clean neutral flight).
   * Applied starting at `disturbanceStartSec` (default: 1.0 s).
   */
  injectedStickBias?: number;
  injectedRollTrimWheelBias?: number;
  injectedRudderBias?: number;
  externalRollMomentLbFt?: number;
  crosswindEastFps?: number;
  crosswindEndSec?: number;
  disturbanceStartSec?: number;
  /** Thresholds for recording first divergence. */
  bankDivergenceThresholdDeg?: number;
  surfaceDivergenceThresholdNorm?: number;
}

export interface F35bRollSample {
  tick: number;
  elapsedSeconds: number;
  decodedAileron: number;
  decodedRollTrim: number;
  decodedRudder: number;
  postArbiterAileron: number;
  postArbiterRollTrim: number;
  rollOwner: AxisOwner;
  pitchOwner: AxisOwner;
  commandedAileron: number;
  commandedRollTrim: number;
  commandedThrottle: number;
  controlLawMode: number;
  fbwEnabled: number;
  fullStickRollRateDegPerSec: number;
  kcas: number;
  mach: number;
  qbarPsf: number;
  thrustLbf: number;
  betaDeg: number;
  pDegS: number;
  qDegS: number;
  rDegS: number;
  bankDeg: number;
  aileronPosNorm: number;
  leftAileronPosRad: number;
  rudderPosNorm: number;
  rollIntegrator: number;
  lTotalLbFt: number;
  lAeroLbFt: number;
  lPropLbFt: number;
  lExternalLbFt: number;
  clbLbFt: number;
  clpLbFt: number;
  clrLbFt: number;
  cldaLbFt: number;
  cldrLbFt: number;
  cgYIn: number;
}

export interface F35bRollRunResult {
  engineModel: EngineModelId;
  modelName: string;
  physicsHz: number;
  airspeedKts: number;
  throttle: number;
  controlLaw: FlightControlLawMode;
  autopilotEngaged: boolean;
  maxAbsBankDeg: number;
  maxAbsRollRateDegS: number;
  maxAbsBetaDeg: number;
  maxMach: number;
  maxQbarPsf: number;
  maxAbsAileronPosNorm: number;
  maxAbsRudderPosNorm: number;
  maxAbsTotalRollMomentLbFt: number;
  maxAbsPropulsionRollMomentLbFt: number;
  maxAbsExternalRollMomentLbFt: number;
  maxAbsCgYIn: number;
  firstBankDivergence: F35bRollSample | null;
  firstSurfaceDivergence: F35bRollSample | null;
  lastSample: F35bRollSample;
  samples: F35bRollSample[];
}

const DEFAULT_AP_SETTINGS: AutopilotSettingsV1 = {
  version: 1,
  backend: "ours",
  axes: { roll: true, pitch: true, yaw: true, throttle: false, gear: false, flaps: false },
  throttleMode: "hold",
};

/**
 * Small, deterministic WASM fixture for clean vs disturbed F-35B lateral/roll
 * diagnostics. Uses the real JSBSim WASM runtime, ControlArbiter, auto-trim,
 * and applyFlightControls pipeline without mutating browser globals.
 */
export async function runF35bRollFixture(options: F35bRollFixtureOptions = {}): Promise<F35bRollRunResult> {
  const {
    engineModel = "plant",
    airspeedKts = 650,
    altFt = 10_000,
    headingDeg = 0,
    throttle = 1.0,
    physicsHz = 60,
    seconds = 15,
    controlLaw = "auto",
    autopilotEngaged = false,
    autoPitchTrim = true,
    autoRollTrim = true,
    injectedStickBias = 0,
    injectedRollTrimWheelBias = 0,
    injectedRudderBias = 0,
    externalRollMomentLbFt = 0,
    crosswindEastFps = 0,
    crosswindEndSec = 3.0,
    disturbanceStartSec = 1.0,
    bankDivergenceThresholdDeg = 0.05,
    surfaceDivergenceThresholdNorm = 0.005,
  } = options;

  const dt = 1 / physicsHz;
  const profile = getFdmProfile("f-35b", engineModel);
  const dataPackage = profile.dataPackage ?? "f-35b";
  const manifest: unknown = JSON.parse(readFileSync("public/jsbsim-data/manifest.json", "utf8"));
  const params = flightParameterDefaults();
  const trimTuning = readAutoTrimTuning(params);
  const pilotRollRateDegS = params.get("osfs.aircraft.fullStickRollRate");
  const rollTrimRange = params.get("osfs.aircraft.rollTrimRange");
  const stickOverride = params.get("osfs.autopilot.stickOverride");

  const sdk = await JSBSimSdk.create({
    moduleUrl: wasmModuleUrl,
    wasmUrl: wasmBinaryUrl,
    persistence: { enabled: false },
    log: { console: false },
  });
  const g = (property: string) => sdk.getPropertyValue(property);
  const s = (property: string, value: number) => sdk.setPropertyValue(property, value);

  try {
    for (const file of resolveAircraftDataFiles(manifest, dataPackage)) {
      const xml = readFileSync("public/jsbsim-data/" + file, "utf8");
      const momentXml =
        '<moment name="fixture-roll" frame="BODY"><direction><x>1</x><y>0</y><z>0</z></direction></moment>';
      const content =
        externalRollMomentLbFt !== 0 && file.endsWith(`/${profile.model}.xml`)
          ? xml.replace("<external_reactions>", `<external_reactions>${momentXml}`)
          : xml;
      sdk.writeDataFile(file, content);
    }
    sdk.configurePaths({
      rootDir: "/runtime",
      aircraftPath: "aircraft",
      enginePath: profile.dataPaths?.enginePath ?? "aircraft/F-35B-jsbsim/Engines",
      systemsPath: profile.dataPaths?.systemsPath ?? "aircraft/F-35B-jsbsim/Systems",
    });
    sdk.loadModelOrThrow(profile.model);
    sdk.setDt(dt);

    const initialPitchTrim = profile.initialProperties?.["fcs/pitch-trim-cmd-norm"] ?? -0.059;
    const initial: Record<string, number> = {
      "ic/lat-geod-deg": 35,
      "ic/long-gc-deg": -110,
      "ic/terrain-elevation-ft": 0,
      "ic/h-sl-ft": altFt,
      "ic/psi-true-deg": headingDeg,
      "ic/vc-kts": airspeedKts,
      "ic/theta-deg": profile.initialPitchDeg ?? 1.92,
      "ic/gamma-deg": 0,
      "ic/alpha-deg": profile.initialPitchDeg ?? 1.92,
      "ic/phi-deg": 0,
      "gear/gear-cmd-norm": 0,
      "gear/gear-pos-norm": 0,
      "fcs/throttle-cmd-norm": throttle,
      "fcs/pitch-trim-cmd-norm": initialPitchTrim,
      "fcs/mixture-cmd-norm": 1,
      "fcs/stovl-cmd-norm": 0,
      "fcs/stovl-pos-norm": 0,
      "fcs/control-law-mode": controlLaw === "manual" ? 1 : controlLaw === "fly-by-wire" ? 2 : 0,
      "fcs/full-stick-roll-rate-deg_sec": pilotRollRateDegS,
      "fcs/aileron-cmd-norm": 0,
      "fcs/roll-trim-cmd-norm": 0,
      "fcs/elevator-cmd-norm": 0,
      "fcs/rudder-cmd-norm": 0,
      "stores/external-tank[0]/attached": 0,
      "stores/external-tank[1]/attached": 0,
      ...(engineModel === "empirical" ? { "fcs/throttle1": 0, "fcs/throttle2": 0, "fcs/throttle3": 0 } : {}),
    };
    const initialize = () => {
      for (const [property, value] of Object.entries(initial)) s(property, value);
      if (!sdk.runIc()) throw new Error(`F-35B roll fixture RunIC failed (${engineModel}, ${airspeedKts} KCAS).`);
    };
    initialize();
    s("propulsion/set-running", -1);
    initialize();

    let pitchAutoTrim = createAutoTrimState(autoPitchTrim);
    let rollAutoTrim = createAutoTrimState(autoRollTrim);
    let pitchTrim = initialPitchTrim;
    let rollTrimWheel = 0;
    let arbiterState = setArbiterEngaged(createControlArbiterState(0, 0, throttle), autopilotEngaged);

    const totalTicks = Math.round(seconds * physicsHz);
    const disturbanceStartTick = Math.round(disturbanceStartSec * physicsHz);
    const crosswindEndTick = Math.round(crosswindEndSec * physicsHz);

    let maxAbsBankDeg = 0;
    let maxAbsRollRateDegS = 0;
    let maxAbsBetaDeg = 0;
    let maxMach = 0;
    let maxQbarPsf = 0;
    let maxAbsAileronPosNorm = 0;
    let maxAbsRudderPosNorm = 0;
    let maxAbsTotalRollMomentLbFt = 0;
    let maxAbsPropulsionRollMomentLbFt = 0;
    let maxAbsExternalRollMomentLbFt = 0;
    let maxAbsCgYIn = 0;
    let firstBankDivergence: F35bRollSample | null = null;
    let firstSurfaceDivergence: F35bRollSample | null = null;
    let lastSample!: F35bRollSample;
    const samples: F35bRollSample[] = [];

    for (let tick = 0; tick <= totalTicks; tick++) {
      const disturbanceActive = tick >= disturbanceStartTick;
      if (crosswindEastFps !== 0 && tick === disturbanceStartTick) s("atmosphere/wind-east-fps", crosswindEastFps);
      if (crosswindEastFps !== 0 && tick === crosswindEndTick) s("atmosphere/wind-east-fps", 0);
      if (externalRollMomentLbFt !== 0 && tick === disturbanceStartTick) {
        s("external_reactions/fixture-roll/magnitude-lbsft", externalRollMomentLbFt);
      }

      const decoded: ControlSurfaceState = {
        elevator: 0,
        aileron: disturbanceActive ? injectedStickBias : 0,
        rudder: disturbanceActive ? injectedRudderBias : 0,
        throttle,
        pitchTrim,
        rollTrim: disturbanceActive && injectedRollTrimWheelBias !== 0 ? injectedRollTrimWheelBias : rollTrimWheel,
        flaps: 0,
        brake: 0,
      };

      const stepped = stepControlArbiter(arbiterState, {
        settings: DEFAULT_AP_SETTINGS,
        ardupilot: DISCONNECTED_ARDUPILOT_STATUS,
        pilot: decoded,
        gearDownNorm: 0,
        flight: {
          dt,
          onGround: false,
          rollRad: g("attitude/phi-rad"),
          rollRateRad: g("velocities/p-rad_sec"),
          pitchRad: g("attitude/theta-rad"),
          pitchRateRad: g("velocities/q-rad_sec"),
          headingRad: g("attitude/psi-rad"),
          yawRateRad: g("velocities/r-rad_sec"),
          airspeedKts: g("velocities/vc-kts"),
        },
        stickOverride,
      });
      arbiterState = stepped.state;
      const ap = stepped.result;
      const commanded: ControlSurfaceState = { ...ap.controls };

      const fullStickRollRateDegPerSec =
        ap.owners.roll === "pilot" ? pilotRollRateDegS : profile.fullStickRollRate!.sourceDegPerSec;
      const lawHoldsBank = g(profile.controlLaw!.enabledProperty) > 0.5;

      if (ap.owners.pitch === "pilot") {
        const pitched = stepPitchAutoTrim(
          pitchAutoTrim,
          {
            dt,
            pitchAccelRad: g("accelerations/qdot-rad_sec2"),
            pitchRateRad: g("velocities/q-rad_sec"),
            elevator: decoded.elevator,
            pitchTrim: commanded.pitchTrim,
            qbarPsf: g("aero/qbar-psf"),
            vtFps: g("velocities/vt-fps"),
            onGround: false,
          },
          trimTuning,
        );
        pitchAutoTrim = pitched.state;
        pitchTrim = pitched.pitchTrim;
        commanded.pitchTrim = pitchTrim;
      }

      if (lawHoldsBank) {
        if (rollAutoTrim.trim !== null) rollAutoTrim = createAutoTrimState(rollAutoTrim.enabled);
      } else if (ap.owners.roll === "pilot") {
        const rolled = stepRollAutoTrim(
          rollAutoTrim,
          {
            dt,
            rollAccelRad: g("accelerations/pdot-rad_sec2"),
            rollRateRad: g("velocities/p-rad_sec"),
            aileron: decoded.aileron,
            rollTrim: commanded.rollTrim,
            qbarPsf: g("aero/qbar-psf"),
            vtFps: g("velocities/vt-fps"),
            onGround: false,
          },
          trimTuning,
        );
        rollAutoTrim = rolled.state;
        rollTrimWheel = rolled.rollTrim;
        commanded.rollTrim = rollTrimWheel;
      }

      applyFlightControls(
        sdk,
        commanded,
        0,
        profile.rudderSign,
        { commandProperty: profile.stovl!.commandProperty, commandNorm: 0 },
        { commandProperty: profile.controlLaw!.commandProperty, mode: controlLaw },
        profile.automaticFlaps.kind === "native"
          ? { commandProperty: profile.automaticFlaps.commandProperty, enabled: true }
          : undefined,
        { property: profile.fullStickRollRate!.property, degPerSec: fullStickRollRateDegPerSec },
        rollTrimRange,
      );

      const sample: F35bRollSample = {
        tick,
        elapsedSeconds: tick * dt,
        decodedAileron: decoded.aileron,
        decodedRollTrim: decoded.rollTrim,
        decodedRudder: decoded.rudder,
        postArbiterAileron: ap.controls.aileron,
        postArbiterRollTrim: ap.controls.rollTrim,
        rollOwner: ap.owners.roll,
        pitchOwner: ap.owners.pitch,
        commandedAileron: commanded.aileron,
        commandedRollTrim: commanded.rollTrim,
        commandedThrottle: commanded.throttle,
        controlLawMode: g("fcs/control-law-mode"),
        fbwEnabled: g("fcs/fbw-enabled"),
        fullStickRollRateDegPerSec,
        kcas: g("velocities/vc-kts"),
        mach: g("velocities/mach"),
        qbarPsf: g("aero/qbar-psf"),
        thrustLbf: g("propulsion/engine/thrust-lbs"),
        betaDeg: g("aero/beta-deg"),
        pDegS: g("velocities/p-rad_sec") * RAD2DEG,
        qDegS: g("velocities/q-rad_sec") * RAD2DEG,
        rDegS: g("velocities/r-rad_sec") * RAD2DEG,
        bankDeg: g("attitude/phi-deg"),
        aileronPosNorm: g("fcs/aileron-pos-norm"),
        leftAileronPosRad: g("fcs/left-aileron-pos-rad"),
        rudderPosNorm: g("fcs/rudder-pos-norm"),
        rollIntegrator: g("fcs/roll-i"),
        lTotalLbFt: g("moments/l-total-lbsft"),
        lAeroLbFt: g("moments/l-aero-lbsft"),
        lPropLbFt: g("moments/l-prop-lbsft"),
        lExternalLbFt: g("moments/l-external-lbsft"),
        clbLbFt: g("aero/coefficient/Clb"),
        clpLbFt: g("aero/coefficient/Clp"),
        clrLbFt: g("aero/coefficient/Clr"),
        cldaLbFt: g("aero/coefficient/Clda"),
        cldrLbFt: g("aero/coefficient/Cldr"),
        cgYIn: g("inertia/cg-y-in"),
      };

      maxAbsBankDeg = Math.max(maxAbsBankDeg, Math.abs(sample.bankDeg));
      maxAbsRollRateDegS = Math.max(maxAbsRollRateDegS, Math.abs(sample.pDegS));
      maxAbsBetaDeg = Math.max(maxAbsBetaDeg, Math.abs(sample.betaDeg));
      maxMach = Math.max(maxMach, sample.mach);
      maxQbarPsf = Math.max(maxQbarPsf, sample.qbarPsf);
      maxAbsAileronPosNorm = Math.max(maxAbsAileronPosNorm, Math.abs(sample.aileronPosNorm));
      maxAbsRudderPosNorm = Math.max(maxAbsRudderPosNorm, Math.abs(sample.rudderPosNorm));
      maxAbsTotalRollMomentLbFt = Math.max(maxAbsTotalRollMomentLbFt, Math.abs(sample.lTotalLbFt));
      maxAbsPropulsionRollMomentLbFt = Math.max(maxAbsPropulsionRollMomentLbFt, Math.abs(sample.lPropLbFt));
      maxAbsExternalRollMomentLbFt = Math.max(maxAbsExternalRollMomentLbFt, Math.abs(sample.lExternalLbFt));
      maxAbsCgYIn = Math.max(maxAbsCgYIn, Math.abs(sample.cgYIn));

      if (!firstBankDivergence && Math.abs(sample.bankDeg) > bankDivergenceThresholdDeg) {
        firstBankDivergence = sample;
      }
      if (
        !firstSurfaceDivergence
        && (Math.abs(sample.aileronPosNorm) > surfaceDivergenceThresholdNorm
          || Math.abs(sample.rudderPosNorm) > surfaceDivergenceThresholdNorm)
      ) {
        firstSurfaceDivergence = sample;
      }
      if (tick % physicsHz === 0 || tick === totalTicks) samples.push(sample);
      lastSample = sample;

      if (tick === totalTicks) break;
      if (!sdk.run()) throw new Error(`F-35B roll fixture step failed at tick ${tick}.`);
    }

    return {
      engineModel,
      modelName: profile.model,
      physicsHz,
      airspeedKts,
      throttle,
      controlLaw,
      autopilotEngaged,
      maxAbsBankDeg,
      maxAbsRollRateDegS,
      maxAbsBetaDeg,
      maxMach,
      maxQbarPsf,
      maxAbsAileronPosNorm,
      maxAbsRudderPosNorm,
      maxAbsTotalRollMomentLbFt,
      maxAbsPropulsionRollMomentLbFt,
      maxAbsExternalRollMomentLbFt,
      maxAbsCgYIn,
      firstBankDivergence,
      firstSurfaceDivergence,
      lastSample,
      samples,
    };
  } finally {
    sdk.destroy();
  }
}
