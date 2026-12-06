import { readFileSync } from "node:fs";
import { JSBSimSdk } from "@felipegalind0/jsbsim";
import { wasmBinaryUrl, wasmModuleUrl } from "@felipegalind0/jsbsim/wasm";
import { createBrowserInputSource } from "@felipegalind0/gamepad-tools/browser";
import { BindingRuntime, type ActionIntentFrame } from "@felipegalind0/gamepad-tools/core";
import { applyFlightControls } from "@0sfs/controls/applyFlightControls";
import {
  createAutoTrimState,
  readAutoTrimTuning,
  stepPitchAutoTrim,
  stepRollAutoTrim,
} from "@0sfs/controls/autoTrim";
import {
  createF35BPitchControllerState,
  stepF35BPitchController,
  type F35BPitchMode,
  type F35BPitchSaturationFlags,
  type F35BVerticalAuthorityMode,
} from "@0sfs/controls/f35bPitchController";
import {
  createFlightInputManager,
  type ControlSurfaceState,
} from "@0sfs/controls/flightInputManager";
import {
  createFlightGamepadAdapter,
  createStandardFlightProfile,
} from "@0sfs/controls/gamepadToolsAdapter";
import { readKeyboardAxes, withKeyboardAxes } from "@0sfs/controls/keyboardAxisBindings";
import { DEFAULT_KEYBOARD_STICK_SETTINGS } from "@0sfs/controls/keyboardStickSettings";
import { DISCONNECTED_ARDUPILOT_STATUS } from "@0sfs/autopilot/ardupilotStatus";
import {
  createControlArbiterState,
  setArbiterEngaged,
  stepControlArbiter,
  type AxisOwner,
} from "@0sfs/autopilot/controlArbiter";
import type { AutopilotSettingsV1 } from "@0sfs/autopilot/autopilotSettings";
import { readPilotG } from "@0sfs/g-forces/gForce";
import { flightParameterDefaults } from "../settings/flightParameters";
import { getFdmProfile, type EngineModelId, type FlightControlLawMode } from "./fdmProfiles";
import { resolveAircraftDataFiles } from "./hydrateJsbsimData";
import { createJsbsimLocalAccelerationSampler } from "./localAccelerationSampler";

const RAD2DEG = 180 / Math.PI;
const G_FPS2 = 32.174049;

export type PitchInputDevice = "gamepad" | "keyboard";

export interface F35bPitchSegment {
  /** Duration of this control segment in simulated seconds. */
  durationSec: number;
  /**
   * Pilot pitch intent in flight sign convention:
   * -1 = full pull (nose up), 0 = neutral/release, +0.5 = half push, +1 = full push (nose down).
   * Mapped to real browser Gamepad axes[1] = -pitchStick (standard Xbox mapping) or
   * KeyboardEvent KeyS (pull) / KeyW (push).
   */
  pitchStick: number;
  /** Optional roll stick intent in [-1, +1] (positive = roll right). Defaults to 0. */
  rollStick?: number;
  /** Optional pilot rudder pedal intent in [-1, +1] (positive = right rudder). Defaults to 0. */
  rudderStick?: number;
  /**
   * Optional pilot turn-coordination pedal assist that drives only the normal rudder pedal
   * command to zero lateral load factor (`accelerations/Ny`) in a banked turn without touching
   * pitch or roll controls.
   */
  coordinateTurn?: boolean;
  /** Optional segment override for aircraft control law ("auto" | "manual" | "fly-by-wire"). */
  controlLaw?: FlightControlLawMode;
  /** Optional segment override for F-35B pitch law ("vertical-accel" | "g-command" | "legacy"). */
  pitchMode?: F35BPitchMode;
  /** Optional segment override for built-in autopilot engage state. */
  autopilotEngaged?: boolean;
  /** Optional segment override for STOVL conversion command [0..1]. */
  stovlConversion?: number;
}

export interface F35bPitchFixtureOptions {
  /** Engine model variant: coupled F135 plant ("plant") or empirical tables ("empirical"). */
  engineModel?: EngineModelId;
  /** Initial calibrated airspeed in knots (default: 650). */
  airspeedKts?: number;
  /** Initial altitude MSL in feet (default: 10000). */
  altFt?: number;
  /** Initial true heading in degrees (default: 0). */
  headingDeg?: number;
  /** Initial bank angle in degrees (default: 0). */
  initialPhiDeg?: number;
  /** Initial pitch angle in degrees (default: profile.initialPitchDeg ?? 1.92). */
  initialThetaDeg?: number;
  /** Constant pilot throttle command [0..1] (default: 1.0). */
  throttle?: number;
  /** Physics integration rate in Hz (default: 60). */
  physicsHz?: number;
  /** Control law selector: "auto" | "manual" | "fly-by-wire" (default: "auto"). */
  controlLaw?: FlightControlLawMode;
  /** F-35B conventional pitch law: "vertical-accel" (default) | "g-command" | "legacy". */
  pitchMode?: F35BPitchMode;
  /** Engage built-in autopilot on roll/pitch/yaw (default: false). */
  autopilotEngaged?: boolean;
  /** Enable generic HUD pitch auto-trim assist (default: true, matching osfs.assist.autoTrim). */
  autoPitchTrim?: boolean;
  /** Enable generic HUD roll auto-trim assist (default: true, matching osfs.assist.autoRollTrim). */
  autoRollTrim?: boolean;
  /** STOVL conversion command [0..1] (default: 0, matching osfs.aircraft.stovlConversion). */
  stovlConversion?: number;
  /** Browser input path to drive: spring-centered gamepad or keyboard (default: "gamepad"). */
  inputDevice?: PitchInputDevice;
  /** Gamepad response mode (default: "smooth", matching osfs.input.gamepadResponse). */
  gamepadResponseMode?: "smooth" | "direct";
  /** Keyboard stick response mode (default: "smooth", matching DEFAULT_KEYBOARD_STICK_SETTINGS.mode). */
  keyboardResponseMode?: "smooth" | "direct" | "rate" | "assist";
  /** Sequence of pilot pitch input segments. Defaults to 2 s pull, 1 s release, 2.5 s half push. */
  segments?: readonly F35bPitchSegment[];
  /** Index of the segment considered the push test window (defaults to last segment with pitchStick > 0). */
  pushSegmentIndex?: number;
}

export interface F35bPitchSample {
  tick: number;
  elapsedSeconds: number;
  segmentIndex: number;
  /** Raw hardware state fed into browser APIs: Gamepad axes[1] or active key code. */
  rawBrowserGamepadAxisY: number | null;
  rawBrowserKeyCode: "KeyW" | "KeyS" | null;
  /** BindingRuntime-evaluated flight.elevator axis intent (after deadzone & invert). */
  rawPitchAxis: number;
  /** FlightInputManager effective elevator output (after smooth/direct response). */
  effectivePitchAxis: number;
  /** Post-ControlArbiter elevator command. */
  postArbiterElevator: number;
  pitchOwner: AxisOwner;
  rollOwner: AxisOwner;
  controlLawMode: number;
  fbwEnabled: number;
  fbwOverride: number;
  stovlCmdNorm: number;
  stovlPosNorm: number;
  pitchMode: F35BPitchMode;
  pitchLawMode: number;
  pitchExternalCmdNorm: number;
  ownsPitchTrim: boolean;
  useExternalCommand: boolean;
  requestedG: number;
  limitedG: number;
  requestedVerticalG: number | null;
  feasibleVerticalG: number | null;
  measuredVerticalG: number | null;
  measuredHorizontalG: number | null;
  verticalAuthority: number | null;
  verticalAuthorityWeight: number;
  verticalAuthorityMode: F35BVerticalAuthorityMode;
  trimAlphaDeg: number;
  qbarAuthority: number;
  saturation: F35BPitchSaturationFlags;
  elevatorCmdNorm: number;
  pitchTrimCmdNorm: number;
  elevatorCmdLimiter: number;
  gLoadNorm: number;
  alphaLimiter: number;
  gLoadError: number;
  gLoadCommand: number;
  pitchActuatorCommand: number;
  elevatorCmdRad: number;
  elevatorPosRad: number;
  elevatorPosNorm: number;
  qDegS: number;
  qdotDegS2: number;
  nyCg: number;
  nzCg: number;
  nPilotZNorm: number;
  pilotG: number;
  hDotFps: number;
  localVertAccelG: number;
  alphaDeg: number;
  betaDeg: number;
  thetaDeg: number;
  phiDeg: number;
  altFt: number;
  kcas: number;
  qbarPsf: number;
}

export interface F35bPitchRunResult {
  engineModel: EngineModelId;
  modelName: string;
  physicsHz: number;
  airspeedKts: number;
  altFt: number;
  throttle: number;
  controlLaw: FlightControlLawMode;
  pitchMode: F35BPitchMode;
  autopilotEngaged: boolean;
  autoPitchTrim: boolean;
  stovlConversion: number;
  inputDevice: PitchInputDevice;
  pushStartSec: number;
  pushStartSample: F35bPitchSample;
  atPushPlus05s: F35bPitchSample | null;
  atPushPlus10s: F35bPitchSample | null;
  lastSample: F35bPitchSample;
  /** First sample during push where effective pitch push >= 0.25 yet active pitch authority blocks push. */
  firstBlockedPushSample: F35bPitchSample | null;
  /** Seconds from pushStartSec until fcs/elevator-cmd-limiter > 0 (null if never). */
  delayToPositiveLimiterSec: number | null;
  /** Seconds from pushStartSec until fcs/pitch-actuator-command > 0 (null if never). */
  delayToPositiveActuatorSec: number | null;
  /** Seconds from pushStartSec until body pitch rate q < -1 deg/s (null if never). */
  delayToNoseDownRateSec: number | null;
  /** Seconds from pushStartSec until body-normal Nz < 1.0 g (null if never). */
  delayToBelow1gSec: number | null;
  /** Seconds from pushStartSec until local-vertical acceleration < 0 g (null if never). */
  delayToLocalVertNegSec: number | null;
  /** Seconds from pushStartSec until sampler-measured verticalG < 0 g (null if never). */
  delayToMeasuredVertNegSec: number | null;
  /** Seconds from pushStartSec until theta drops 0.5 deg below theta(pushStart) (null if never). */
  delayToThetaDrop05DegSec: number | null;
  /** Maximum pitch-UP overshoot above theta(pushStart) during the push window. */
  maxThetaGainDuringPushDeg: number;
  /** Minimum (most nose-up) pitch trim reached across the run. */
  minPitchTrimCmdNorm: number;
  samples: F35bPitchSample[];
}

const DEFAULT_AP_SETTINGS: AutopilotSettingsV1 = {
  version: 1,
  backend: "ours",
  axes: { roll: true, pitch: true, yaw: true, throttle: false, gear: false, flaps: false },
  throttleMode: "hold",
};

export const REPRODUCED_LEGACY_PUSH_SEGMENTS: readonly F35bPitchSegment[] = [
  { durationSec: 2.0, pitchStick: -1.0 },
  { durationSec: 1.0, pitchStick: 0.0 },
  { durationSec: 2.5, pitchStick: 0.5 },
];

function createSyntheticGamepad(axisX: number, axisY: number, timestampMs: number): Gamepad {
  const buttons: GamepadButton[] = Array.from({ length: 16 }, () => ({
    pressed: false,
    touched: false,
    value: 0,
  }));
  return {
    id: "Xbox Wireless Controller (STANDARD GAMEPAD)",
    index: 0,
    connected: true,
    timestamp: timestampMs,
    mapping: "standard",
    axes: [axisX, axisY, 0, 0],
    buttons,
    vibrationActuator: null as unknown as GamepadHapticActuator,
  };
}

/**
 * Deterministic real-WASM + real browser-input-stack fixture for F-35B pitch
 * verification. Exercises createBrowserInputSource -> BindingRuntime ->
 * createFlightGamepadAdapter -> FlightInputManager -> ControlArbiter ->
 * stepF35BPitchController (with exclusive trim ownership) / stepPitchAutoTrim ->
 * applyFlightControls -> JSBSimSdk WASM + createJsbsimLocalAccelerationSampler.
 */
export async function runF35bPitchFixture(options: F35bPitchFixtureOptions = {}): Promise<F35bPitchRunResult> {
  const {
    engineModel = "plant",
    airspeedKts = 650,
    altFt = 10_000,
    headingDeg = 0,
    initialPhiDeg = 0,
    throttle = 1.0,
    physicsHz = 60,
    controlLaw = "auto",
    pitchMode = "vertical-accel",
    autopilotEngaged = false,
    autoPitchTrim = true,
    autoRollTrim = true,
    stovlConversion = 0,
    inputDevice = "gamepad",
    gamepadResponseMode = "smooth",
    keyboardResponseMode = "smooth",
    segments = REPRODUCED_LEGACY_PUSH_SEGMENTS,
  } = options;

  const pushSegmentIndex =
    options.pushSegmentIndex ??
    (() => {
      for (let i = segments.length - 1; i >= 0; i--) {
        if (segments[i]!.pitchStick > 0) return i;
      }
      return segments.length - 1;
    })();

  const dt = 1 / physicsHz;
  const profile = getFdmProfile("f-35b", engineModel);
  const initialThetaDeg = options.initialThetaDeg ?? (profile.initialPitchDeg ?? 1.92);
  const dataPackage = profile.dataPackage ?? "f-35b";
  const manifest: unknown = JSON.parse(readFileSync("public/jsbsim-data/manifest.json", "utf8"));
  const params = flightParameterDefaults();
  params.set("osfs.input.gamepadResponse", gamepadResponseMode);
  params.set("osfs.assist.autoTrim", autoPitchTrim);
  params.set("osfs.aircraft.controlLaw", controlLaw);
  params.set("osfs.aircraft.stovlConversion", stovlConversion);
  if (pitchMode === "vertical-accel" || pitchMode === "legacy") {
    params.set("osfs.aircraft.pitchMode", pitchMode);
  }

  const trimTuning = readAutoTrimTuning(params);
  const pilotRollRateDegS = params.get("osfs.aircraft.fullStickRollRate");
  const rollTrimRange = params.get("osfs.aircraft.rollTrimRange");
  const stickOverride = params.get("osfs.autopilot.stickOverride");

  // Install a controlled navigator.getGamepads provider for the real browser input source.
  const previousGetGamepadsDescriptor = Object.getOwnPropertyDescriptor(navigator, "getGamepads");
  let activeGamepadAxisX = 0;
  let activeGamepadAxisY = 0;
  let simTimeMs = 1_000;
  Object.defineProperty(navigator, "getGamepads", {
    configurable: true,
    writable: true,
    value: () =>
      inputDevice === "gamepad"
        ? [createSyntheticGamepad(activeGamepadAxisX, activeGamepadAxisY, simTimeMs), null, null, null]
        : [null, null, null, null],
  });

  const sdk = await JSBSimSdk.create({
    moduleUrl: wasmModuleUrl,
    wasmUrl: wasmBinaryUrl,
    persistence: { enabled: false },
    log: { console: false },
  });
  const g = (property: string) => sdk.getPropertyValue(property);
  const s = (property: string, value: number) => sdk.setPropertyValue(property, value);

  const inputManager = createFlightInputManager({
    parameters: params,
    initialThrottle: throttle,
    initialGearDown: false,
    rudderSign: profile.rudderSign,
    keyboardStickSettings: {
      ...DEFAULT_KEYBOARD_STICK_SETTINGS,
      mode: keyboardResponseMode,
    },
    getBodyRates: () => ({
      rollRateRad: g("velocities/p-rad_sec"),
      pitchRateRad: g("velocities/q-rad_sec"),
      yawRateRad: g("velocities/r-rad_sec"),
    }),
  });
  const detachWindowInput = inputManager.attach(window);

  let lastEvaluatedPitchIntent = 0;
  const baseAdapter = createFlightGamepadAdapter(inputManager);
  const observedAdapter = {
    ...baseAdapter,
    applyIntents(frame: ActionIntentFrame): void {
      let pitchIntent = 0;
      for (const intent of frame.intents) {
        if (intent.kind === "axis" && intent.actionId === "flight.elevator") {
          pitchIntent += intent.value;
        }
      }
      lastEvaluatedPitchIntent = Math.max(-1, Math.min(1, pitchIntent));
      baseAdapter.applyIntents(frame);
    },
  };

  const browserSource = createBrowserInputSource({ target: window });
  const gamepadResponse = inputManager.getGamepadResponseController();
  const bindingRuntime = new BindingRuntime({
    defaultAxisDeadzone: params.get("osfs.input.stickDeadzone"),
    getAxisDeadzoneMode: () => gamepadResponse.getSettings().deadzoneMode,
    adapter: observedAdapter,
    profile: withKeyboardAxes(
      createStandardFlightProfile(
        browserSource.getSelectedDevice()?.slot ?? 0,
        params.get("osfs.input.stickDeadzone"),
      ),
      readKeyboardAxes(params),
      false,
    ),
  });
  inputManager.setGamepadToolsActive(true);
  const detachSubscription = browserSource.subscribe((frame) => {
    inputManager.setSelectedGamepadSlot(browserSource.getSelectedDevice()?.slot ?? 0);
    bindingRuntime.dispatch(frame);
  });

  let heldKey: "KeyW" | "KeyS" | null = null;
  const setBrowserKeyboardPitch = (pitchStick: number): void => {
    const desired: "KeyW" | "KeyS" | null =
      pitchStick > 0 ? "KeyW" : pitchStick < 0 ? "KeyS" : null;
    if (heldKey === desired) return;
    if (heldKey !== null) {
      window.dispatchEvent(new KeyboardEvent("keyup", { code: heldKey, key: heldKey === "KeyW" ? "w" : "s", bubbles: true }));
    }
    heldKey = desired;
    if (heldKey !== null) {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: heldKey, key: heldKey === "KeyW" ? "w" : "s", bubbles: true }));
    }
  };

  let heldRollKey: "KeyA" | "KeyD" | null = null;
  const setBrowserKeyboardRoll = (rollStick: number): void => {
    const desired: "KeyA" | "KeyD" | null =
      rollStick > 0 ? "KeyD" : rollStick < 0 ? "KeyA" : null;
    if (heldRollKey === desired) return;
    if (heldRollKey !== null) {
      window.dispatchEvent(new KeyboardEvent("keyup", { code: heldRollKey, key: heldRollKey === "KeyD" ? "d" : "a", bubbles: true }));
    }
    heldRollKey = desired;
    if (heldRollKey !== null) {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: heldRollKey, key: heldRollKey === "KeyD" ? "d" : "a", bubbles: true }));
    }
  };

  let localAccelSampler: ReturnType<typeof createJsbsimLocalAccelerationSampler> | null = null;

  try {
    for (const file of resolveAircraftDataFiles(manifest, dataPackage)) {
      sdk.writeDataFile(file, readFileSync("public/jsbsim-data/" + file, "utf8"));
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
      "ic/theta-deg": initialThetaDeg,
      "ic/gamma-deg": 0,
      "ic/alpha-deg": initialThetaDeg,
      "ic/phi-deg": initialPhiDeg,
      "gear/gear-cmd-norm": 0,
      "gear/gear-pos-norm": 0,
      "fcs/throttle-cmd-norm": throttle,
      "fcs/pitch-trim-cmd-norm": initialPitchTrim,
      "fcs/mixture-cmd-norm": 1,
      "fcs/stovl-cmd-norm": stovlConversion,
      "fcs/stovl-pos-norm": stovlConversion,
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
      if (!sdk.runIc()) throw new Error(`F-35B pitch fixture RunIC failed (${engineModel}, ${airspeedKts} KCAS).`);
    };
    initialize();
    s("propulsion/set-running", -1);
    initialize();

    localAccelSampler = createJsbsimLocalAccelerationSampler(sdk);
    let latestLocalAcceleration = localAccelSampler.read();
    let f35bPitchState = createF35BPitchControllerState();

    inputManager.replacePitchTrim(initialPitchTrim);
    inputManager.replaceThrottle(throttle);

    // Prime neutral baseline once so first real pilot input applies immediately (mirrors createFlightSimApp).
    browserSource.tick();

    let pitchAutoTrim = createAutoTrimState(autoPitchTrim);
    let rollAutoTrim = createAutoTrimState(autoRollTrim);
    let currentApEngaged = autopilotEngaged;
    let arbiterState = setArbiterEngaged(createControlArbiterState(0, 0, throttle), currentApEngaged);

    const segmentBoundaries: Array<{
      startTick: number;
      endTick: number;
      segment: F35bPitchSegment;
      index: number;
    }> = [];
    let cursorTick = 0;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const ticks = Math.round(seg.durationSec * physicsHz);
      segmentBoundaries.push({ startTick: cursorTick, endTick: cursorTick + ticks, segment: seg, index: i });
      cursorTick += ticks;
    }
    const totalTicks = cursorTick;
    const pushStartTick = segmentBoundaries[pushSegmentIndex]?.startTick ?? 0;
    const pushStartSec = pushStartTick * dt;

    let prevHDotFps = g("velocities/h-dot-fps");
    let minPitchTrimCmdNorm = initialPitchTrim;
    let turnCoordRudderInt = 0;
    const samples: F35bPitchSample[] = [];

    for (let tick = 0; tick < totalTicks; tick++) {
      simTimeMs += dt * 1000;
      const entry =
        segmentBoundaries.find((b) => tick >= b.startTick && tick < b.endTick) ??
        segmentBoundaries[segmentBoundaries.length - 1]!;
      const seg = entry.segment;

      const segControlLaw = seg.controlLaw ?? controlLaw;
      const segPitchMode = seg.pitchMode ?? pitchMode;
      const segStovl = seg.stovlConversion ?? stovlConversion;
      const segApEngaged = seg.autopilotEngaged ?? autopilotEngaged;
      if (segApEngaged !== currentApEngaged) {
        currentApEngaged = segApEngaged;
        arbiterState = setArbiterEngaged(arbiterState, currentApEngaged);
      }

      const rollStick = seg.rollStick ?? 0;
      if (inputDevice === "gamepad") {
        // Standard browser Gamepad API: axes[1] = -1 is forward (push / nose-down), +1 is back (pull / nose-up).
        activeGamepadAxisX = rollStick;
        activeGamepadAxisY = -seg.pitchStick;
      } else {
        setBrowserKeyboardPitch(seg.pitchStick);
        setBrowserKeyboardRoll(rollStick);
      }

      browserSource.tick();
      const decoded = inputManager.poll(dt);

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

      if (seg.coordinateTurn && ap.owners.yaw === "pilot") {
        // Pilot stepping on rudder pedals to keep the turn coordinated (Ny ≈ 0).
        const ny = g("accelerations/Ny");
        turnCoordRudderInt = Math.max(-1, Math.min(1, turnCoordRudderInt - ny * dt * 2.5));
        commanded.rudder = Math.max(-1, Math.min(1, -2.0 * ny + turnCoordRudderInt));
      } else {
        turnCoordRudderInt = 0;
        if (seg.rudderStick !== undefined && ap.owners.yaw === "pilot") {
          commanded.rudder = Math.max(-1, Math.min(1, seg.rudderStick));
        }
      }

      const fullStickRollRateDegPerSec =
        ap.owners.roll === "pilot" ? pilotRollRateDegS : profile.fullStickRollRate!.sourceDegPerSec;
      const fbwEnabled = segControlLaw !== "manual";
      const lawHoldsBank = fbwEnabled && g(profile.controlLaw!.enabledProperty) > 0.5;

      // Exact createFlightSimApp.ts F-35B external pitch law + exclusive pitch-trim ownership.
      const pitchOut = stepF35BPitchController(f35bPitchState, {
        dtSec: dt,
        pitchMode: segPitchMode,
        fbwEnabled,
        owner: ap.owners.pitch,
        onGround: false,
        stovlPosNorm: g(profile.stovl!.positionProperty),
        stovlCmdNorm: segStovl,
        elevatorAxis: decoded.elevator,
        nzCg: g("accelerations/Nz"),
        pilotG: readPilotG(sdk),
        localAcceleration: latestLocalAcceleration,
        alphaRad: g("aero/alpha-rad"),
        pitchRateRadS: g("velocities/q-rad_sec"),
        qbarPsf: g("aero/qbar-psf"),
        vtFps: g("velocities/vt-fps"),
        mach: g("velocities/mach"),
        weightLbs: g("inertia/weight-lbs"),
        flapRad: g("fcs/tef-pos-rad"),
        elevatorPosNorm: g("fcs/elevator-pos-norm"),
      });

      if (pitchOut.ownsPitchTrim) {
        if (pitchAutoTrim.trim !== null) pitchAutoTrim = createAutoTrimState(pitchAutoTrim.enabled);
      } else if (ap.owners.pitch === "pilot") {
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
        commanded.pitchTrim = pitched.pitchTrim;
        inputManager.replacePitchTrim(pitched.pitchTrim);
      }

      // Exact createFlightSimApp.ts roll auto-trim stand-down under F-35B FBW.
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
        commanded.rollTrim = rolled.rollTrim;
        inputManager.replaceRollTrim(rolled.rollTrim);
      }

      applyFlightControls(
        sdk,
        commanded,
        0,
        profile.rudderSign,
        { commandProperty: profile.stovl!.commandProperty, commandNorm: segStovl },
        { commandProperty: profile.controlLaw!.commandProperty, mode: segControlLaw },
        profile.automaticFlaps.kind === "native"
          ? { commandProperty: profile.automaticFlaps.commandProperty, enabled: true }
          : undefined,
        { property: profile.fullStickRollRate!.property, degPerSec: fullStickRollRateDegPerSec },
        rollTrimRange,
        profile.externalPitch
          ? {
              modeProperty: profile.externalPitch.modeProperty,
              commandProperty: profile.externalPitch.commandProperty,
              useExternalCommand: pitchOut.useExternalCommand,
              commandNorm: pitchOut.useExternalCommand ? pitchOut.elevatorCmdNorm : 0,
            }
          : undefined,
      );

      if (!sdk.run()) throw new Error(`F-35B pitch fixture step failed at tick ${tick}.`);

      // Accepted step: commit controller state and sample CG local acceleration.
      f35bPitchState = pitchOut.state;
      latestLocalAcceleration = localAccelSampler.read();

      const hDotFps = g("velocities/h-dot-fps");
      const localVertAccelG = (hDotFps - prevHDotFps) / (dt * G_FPS2);
      prevHDotFps = hDotFps;

      const pitchTrimCmdNorm = g("fcs/pitch-trim-cmd-norm");
      minPitchTrimCmdNorm = Math.min(minPitchTrimCmdNorm, pitchTrimCmdNorm);

      const postSample = latestLocalAcceleration.available ? latestLocalAcceleration.sample : null;

      samples.push({
        tick: tick + 1,
        elapsedSeconds: (tick + 1) * dt,
        segmentIndex: entry.index,
        rawBrowserGamepadAxisY: inputDevice === "gamepad" ? activeGamepadAxisY : null,
        rawBrowserKeyCode: inputDevice === "keyboard" ? heldKey : null,
        rawPitchAxis: lastEvaluatedPitchIntent,
        effectivePitchAxis: decoded.elevator,
        postArbiterElevator: ap.controls.elevator,
        pitchOwner: ap.owners.pitch,
        rollOwner: ap.owners.roll,
        controlLawMode: g("fcs/control-law-mode"),
        fbwEnabled: g("fcs/fbw-enabled"),
        fbwOverride: g("fcs/fbw-override"),
        stovlCmdNorm: g("fcs/stovl-cmd-norm"),
        stovlPosNorm: g("fcs/stovl-pos-norm"),
        pitchMode: segPitchMode,
        pitchLawMode: profile.externalPitch ? g(profile.externalPitch.modeProperty) : 0,
        pitchExternalCmdNorm: profile.externalPitch ? g(profile.externalPitch.commandProperty) : 0,
        ownsPitchTrim: pitchOut.ownsPitchTrim,
        useExternalCommand: pitchOut.useExternalCommand,
        requestedG: pitchOut.telemetry.requestedG,
        limitedG: pitchOut.telemetry.limitedG,
        requestedVerticalG: pitchOut.telemetry.requestedVerticalG,
        feasibleVerticalG: pitchOut.telemetry.feasibleVerticalG,
        measuredVerticalG: postSample ? postSample.verticalG : null,
        measuredHorizontalG: postSample ? postSample.horizontalG : null,
        verticalAuthority: pitchOut.telemetry.verticalAuthority,
        verticalAuthorityWeight: pitchOut.telemetry.verticalAuthorityWeight,
        verticalAuthorityMode: pitchOut.telemetry.verticalAuthorityMode,
        trimAlphaDeg: pitchOut.telemetry.trimAlphaRad * RAD2DEG,
        qbarAuthority: pitchOut.telemetry.qbarAuthority,
        saturation: { ...pitchOut.telemetry.saturation },
        elevatorCmdNorm: g("fcs/elevator-cmd-norm"),
        pitchTrimCmdNorm,
        elevatorCmdLimiter: g("fcs/elevator-cmd-limiter"),
        gLoadNorm: g("fcs/g-load-norm"),
        alphaLimiter: g("fcs/alpha-limiter"),
        gLoadError: g("fcs/g-load-error"),
        gLoadCommand: g("fcs/g-load-command"),
        pitchActuatorCommand: g("fcs/pitch-actuator-command"),
        elevatorCmdRad: g("fcs/elevator-cmd-rad"),
        elevatorPosRad: g("fcs/elevator-pos-rad"),
        elevatorPosNorm: g("fcs/elevator-pos-norm"),
        qDegS: g("velocities/q-rad_sec") * RAD2DEG,
        qdotDegS2: g("accelerations/qdot-rad_sec2") * RAD2DEG,
        nyCg: g("accelerations/Ny"),
        nzCg: g("accelerations/Nz"),
        nPilotZNorm: g("accelerations/n-pilot-z-norm"),
        pilotG: readPilotG(sdk),
        hDotFps,
        localVertAccelG,
        alphaDeg: g("aero/alpha-deg"),
        betaDeg: g("aero/beta-deg"),
        thetaDeg: g("attitude/theta-deg"),
        phiDeg: g("attitude/phi-deg"),
        altFt: g("position/h-sl-ft"),
        kcas: g("velocities/vc-kts"),
        qbarPsf: g("aero/qbar-psf"),
      });
    }

    const pushStartSample = samples[Math.max(0, pushStartTick - 1)] ?? samples[0]!;
    const pushSamples = samples.slice(pushStartTick);
    const sampleAtOffset = (offsetSec: number): F35bPitchSample | null => {
      const idx = pushStartTick + Math.round(offsetSec * physicsHz) - 1;
      return idx >= 0 && idx < samples.length ? samples[idx]! : null;
    };

    const firstDelay = (pred: (sample: F35bPitchSample) => boolean): number | null => {
      const hit = pushSamples.find(pred);
      return hit ? Number((hit.elapsedSeconds - pushStartSec).toFixed(4)) : null;
    };

    const firstBlockedPushSample =
      pushSamples.find((sample) =>
        sample.effectivePitchAxis >= 0.25 &&
        (sample.useExternalCommand ? sample.pitchActuatorCommand <= 0 : sample.elevatorCmdLimiter <= 0),
      ) ?? null;

    let maxThetaGainDuringPushDeg = 0;
    for (const sample of pushSamples) {
      maxThetaGainDuringPushDeg = Math.max(maxThetaGainDuringPushDeg, sample.thetaDeg - pushStartSample.thetaDeg);
    }

    return {
      engineModel,
      modelName: profile.model,
      physicsHz,
      airspeedKts,
      altFt,
      throttle,
      controlLaw,
      pitchMode,
      autopilotEngaged,
      autoPitchTrim,
      stovlConversion,
      inputDevice,
      pushStartSec,
      pushStartSample,
      atPushPlus05s: sampleAtOffset(0.5),
      atPushPlus10s: sampleAtOffset(1.0),
      lastSample: samples[samples.length - 1]!,
      firstBlockedPushSample,
      delayToPositiveLimiterSec: firstDelay((sample) => sample.elevatorCmdLimiter > 0),
      delayToPositiveActuatorSec: firstDelay((sample) => sample.pitchActuatorCommand > 0),
      delayToNoseDownRateSec: firstDelay((sample) => sample.qDegS < -1.0),
      delayToBelow1gSec: firstDelay((sample) => sample.nzCg < 1.0),
      delayToLocalVertNegSec: firstDelay((sample) => sample.localVertAccelG < 0),
      delayToMeasuredVertNegSec: firstDelay((sample) => sample.measuredVerticalG !== null && sample.measuredVerticalG < 0),
      delayToThetaDrop05DegSec: firstDelay((sample) => sample.thetaDeg <= pushStartSample.thetaDeg - 0.5),
      maxThetaGainDuringPushDeg,
      minPitchTrimCmdNorm,
      samples,
    };
  } finally {
    setBrowserKeyboardPitch(0);
    setBrowserKeyboardRoll(0);
    localAccelSampler?.dispose();
    detachSubscription();
    browserSource.dispose();
    detachWindowInput();
    inputManager.dispose();
    sdk.destroy();
    if (previousGetGamepadsDescriptor) {
      Object.defineProperty(navigator, "getGamepads", previousGetGamepadsDescriptor);
    } else {
      delete (navigator as unknown as { getGamepads?: unknown }).getGamepads;
    }
  }
}
