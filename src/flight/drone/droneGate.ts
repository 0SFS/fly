/**
 * The only drone module the flight startup graph imports. The feature chunk
 * loads from `loadDroneFeature` and from nowhere else.
 */
import { DJI_QUADCOPTER_MOD_ID, QUADCOPTER_MOD_ID, quadAircraftIds } from "./quadRegistry";
import type { WaypointCostWeights, WaypointGuidanceOutput } from "@0sfs/multirotor/waypointGuidance";

export const DRONE_MOD_ID = DJI_QUADCOPTER_MOD_ID;
export const QUAD_LAYER_IDS = [QUADCOPTER_MOD_ID, DJI_QUADCOPTER_MOD_ID, "0sfs/dji-mini2", "0sfs/dji-air2s"] as const;
export const DRONE_AIRCRAFT_IDS = ["dji-mini2", "dji-air2s"] as const;
export type DroneAircraftId = (typeof DRONE_AIRCRAFT_IDS)[number];

/** One NED waypoint leg for the generic quadrotor guidance adapter. */
export interface DroneWaypointRequest {
  targetId: string;
  /** Absolute GPS target; the quad adapter converts it to local NED each step. */
  targetLatitudeDeg: number;
  targetLongitudeDeg: number;
  targetAltitudeMslM: number;
  arrivalSpeedMps: number;
  arrivalRadiusM: number;
  landAtWaypoint: boolean;
  /** A waypoint never arms a grounded aircraft without this explicit request. */
  takeoffRequested?: boolean;
  costs?: Partial<WaypointCostWeights>;
}
export interface DroneWaypointTelemetry {
  aircraftId: string;
  guidance: WaypointGuidanceOutput | null;
  landed: boolean;
}

export type DroneMotorPosition = "front-left" | "front-right" | "rear-left" | "rear-right";
export interface DroneMotorReading {
  position: DroneMotorPosition;
  rpm: number;
  direction: 1 | -1;
}
/** Simulated rotor speeds from the plant, not ESC telemetry. */
export interface DroneMotorTelemetry {
  aircraftId: string;
  label: string;
  hoverRpm: number;
  maxRpm: number;
  /** Advances with physics only, so instruments freeze while paused. */
  simTimeS: number;
  motors: readonly DroneMotorReading[];
  source: "simulated";
}

/** Acoustic inputs from the accepted rotor plant step, in the physical rotor order. */
export interface DroneAcousticRotor {
  rpm: number;
  thrustN: number;
  shaftTorqueNm: number;
  inducedVelocityMps: number;
  vrs: number;
  valid: boolean;
}
export interface DroneAcousticSample {
  valid: boolean;
  armed: boolean;
  simTimeS: number;
  airDensityKgM3: number;
  /** Body axes: forward, right, down; relative to the air, in m/s. */
  airVelocityBodyMps: readonly [number, number, number];
  rotors: readonly DroneAcousticRotor[];
}
/** Mechanical power at the rotor shafts. The quad plant does not model
 * battery or ESC losses, so label this separately from electrical input. */
export function rotorShaftPowerW(sample: DroneAcousticSample | null) {
  if (!sample?.valid || !sample.armed) return 0;
  const watts = sample.rotors.reduce((sum, rotor) =>
    sum + Math.abs(rotor.shaftTorqueNm * rotor.rpm * 2 * Math.PI / 60), 0);
  return Number.isFinite(watts) ? watts : 0;
}

export interface DroneAcousticTelemetry extends DroneAcousticSample {
  aircraftId: string;
  propulsionId?: string;
}

export function isDroneAircraftId(id: string): id is DroneAircraftId {
  return (DRONE_AIRCRAFT_IDS as readonly string[]).includes(id) || quadAircraftIds().includes(id);
}

export interface DroneMeshMount {
  mount(modelRoot: import("@babylonjs/core").TransformNode): () => void;
  dispose(): void;
}

export interface DroneFeatureHooks {
  /** UI owned by the applied feature; closing its tab only detaches it. */
  cameraTab?(): HTMLElement;
  /** A propulsion-specific instrument supplied only by the applied lazy feature. */
  createEngineMonitor?(root: HTMLElement, options: import("@0sfs/engines/engineMonitor").EngineMonitorOptions): import("@0sfs/engines/engineMonitor").EngineMonitorHandle;
  /** Immediately releases a removed active aircraft and clears its native wrench. */
  releaseAircraft?(aircraftId: string): void;
  /** The development simulator bridge's port into the applied feature. */
  simBridge?: DroneSimPort;
  beforeStep(step: DroneStepContext): void;
  afterView(view: DroneViewContext): void;
  dispose(): void;
}

/** Where a still was taken. Headings are degrees clockwise from north in [0, 360); pitches are negative-down. */
export interface DroneStillPose {
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  gimbalPitchDeg: number;
  gimbalYawDeg: number;
  gimbalRollDeg: number;
  latDeg: number;
  lonDeg: number;
  altM: number;
  aglM: number | null;
  timestampIso: string;
}

/** One still from the shared single-shot routine. */
export interface DroneStill {
  jpeg: Uint8Array;
  width: number;
  height: number;
  scale: number;
  /** Lowercase hexadecimal SHA-256 of `jpeg`. */
  sha256: string;
  pose: DroneStillPose;
  simTimeS: number;
}

export interface DroneSimProfile {
  aircraftId: string;
  nativeWidth: number;
  nativeHeight: number;
  hfovRad: number;
  vfovRad: number;
  gimbalMinDeg: number;
  gimbalMaxDeg: number;
}

export interface DroneSimTargets {
  /** Degrees clockwise from north. */
  yawDeg: number;
  /** Degrees, negative-down. */
  gimbalPitchDeg: number;
}

export interface DroneSimTelemetry {
  simTimeS: number;
  headingDeg: number;
  yawRateDegPerSec: number;
  gimbalPitchDeg: number;
  gimbalPitchRateDegPerSec: number;
  cameraOrientation: { yawDeg: number; pitchDeg: number; rollDeg: number };
  /** The simulator's own settle judgment; a remote app applies its own profile. */
  settled: boolean;
  onGround: boolean;
  armed: boolean;
  latDeg: number;
  lonDeg: number;
  altM: number;
  aglM: number | null;
}

/** What the development-only simulator bridge may ask of the applied drone feature. */
export interface DroneSimPort {
  profile(): DroneSimProfile | null;
  webgpu(): boolean;
  /** Targets take command authority from the desktop panel, the phone and the 360 sequence; null releases it. */
  setAuthority(targets: DroneSimTargets | null): void;
  /** The controller's deterministic hover, anchored where the aircraft is at the next physics step. */
  resetHover(): void;
  telemetry(): DroneSimTelemetry | null;
  /** Bumped by a discontinuity the session did not make: a placement, a recovery or a new flight model. */
  generation(): number;
  /** One native-size still on the next eligible frame. Rejects with a coded refusal. */
  captureStill(signal?: AbortSignal): Promise<DroneStill>;
}

export interface DroneStepContext {
  dtSeconds: number;
  sdk: import("@felipegalind0/jsbsim").JSBSimSdk;
  command: DroneStickCommand;
  motorsDisabled?: boolean;
  scenarioGimbalYawDeg?: number;
  terrainMeters: number | null;
}

export interface DroneViewContext {
  paused?: boolean;
  terrainMeters?: number | null;
  state: import("@0sfs/ground-contact/flightState").FlightState;
  scene: import("@babylonjs/core").Scene;
  aircraftRoot: import("@babylonjs/core").TransformNode;
  requestRender(): void;
  /** WebGPU when the flight renderer selected it. Capture refuses anything else. */
  rendererMode: "webgpu" | "webgl2" | "webgl";
}

export interface DroneStickCommand {
  pitch: number;
  roll: number;
  vertical: number;
  yaw: number;
  yawMode: "angularVelocity" | "angle";
  yawAngleDeg: number | null;
  gimbalPitchDeg: number;
  sport: boolean;
  shutter: boolean;
  capture360: boolean;
}

/** Phone command fields the gate accepts without importing the quad protocol. */
export interface DronePhoneCommand {
  droneId: string;
  pitch: number;
  roll: number;
  vertical: number;
  yaw: number;
  yawMode: "angularVelocity" | "angle";
  yawAngleDeg?: number;
  gimbalPitchDeg: number;
  sport?: boolean;
  shutter?: 1;
  capture360?: boolean;
}

type FeatureModule = {
  attach(hooks: { setHooks(next: DroneFeatureHooks | null): void; setMesh(next: DroneMeshMount | null): void }): void;
};

let hooks: DroneFeatureHooks | null = null;
let mesh: DroneMeshMount | null = null;
let loading: Promise<void> | null = null;
let disposed = false;
let activeId: string | null = null;
let gimbalTarget = 0;
let captureHeld = false;
let telemetry: Record<string, unknown> | null = null;
let motorTelemetry: DroneMotorTelemetry | null = null;
let acousticTelemetry: DroneAcousticTelemetry | null = null;
let refusal: string | null = null;
let waypointRequest: { aircraftId: string; request: Readonly<DroneWaypointRequest> } | null = null;
let waypointTelemetry: DroneWaypointTelemetry | null = null;
let removalSwitch: ((modId: string, removedAircraftIds: readonly string[]) => void) | null = null;

export function noteActiveAircraft(id: string): void {
  if (activeId !== id) {
    waypointRequest = null;
    waypointTelemetry = null;
  }
  activeId = id;
  if (motorTelemetry?.aircraftId !== id) motorTelemetry = null;
  if (acousticTelemetry?.aircraftId !== id) acousticTelemetry = null;
}

/** Set or clear a waypoint leg for the currently selected quad airframe. */
export function setDroneWaypointRequest(aircraftId: string, request: DroneWaypointRequest | null): void {
  if (request === null) {
    if (waypointRequest?.aircraftId === aircraftId) waypointRequest = null;
    if (waypointTelemetry?.aircraftId === aircraftId) waypointTelemetry = null;
    return;
  }
  if (activeId !== aircraftId) throw new Error("A waypoint request must target the selected drone aircraft.");
  waypointRequest = {
    aircraftId,
    request: Object.freeze({
      ...request,
      ...(request.costs ? { costs: Object.freeze({ ...request.costs }) } : {}),
    }),
  };
  waypointTelemetry = null;
}

export function droneWaypointRequestFor(aircraftId: string): Readonly<DroneWaypointRequest> | null {
  return waypointRequest?.aircraftId === aircraftId ? waypointRequest.request : null;
}

export function setDroneWaypointTelemetry(
  aircraftId: string, guidance: WaypointGuidanceOutput | null, landed: boolean,
): void {
  waypointTelemetry = { aircraftId, guidance, landed };
}

export function droneWaypointTelemetryFor(aircraftId: string): Readonly<DroneWaypointTelemetry> | null {
  return waypointTelemetry?.aircraftId === aircraftId ? waypointTelemetry : null;
}

export function activeAircraftId(): string | null {
  return activeId;
}

export function droneHeldGimbal(): number {
  return gimbalTarget;
}

export function setDroneHeldGimbal(deg: number): void {
  gimbalTarget = deg;
}

export function nudgeDroneGimbal(deltaDeg: number, minDeg: number, maxDeg: number): void {
  gimbalTarget = Math.min(maxDeg, Math.max(minDeg, gimbalTarget + deltaDeg));
}

export function droneHeldCapture(): boolean {
  return captureHeld;
}

export function setDroneHeldCapture(on: boolean): void {
  captureHeld = on;
}

export function toggleDroneCapture(): void {
  captureHeld = !captureHeld;
}

export function setDroneTelemetry(next: Record<string, unknown> | null): void {
  telemetry = next;
}

export function droneRefusal(): string | null {
  return refusal;
}

export function setDroneRefusal(next: string | null): void {
  refusal = next;
}

export function droneTelemetry(): Record<string, unknown> | null {
  return telemetry;
}

export function setDroneMotorTelemetry(next: DroneMotorTelemetry | null): void {
  motorTelemetry = next;
}

export function droneMotorTelemetry(): DroneMotorTelemetry | null {
  return motorTelemetry;
}

export function setDroneAcousticTelemetry(next: DroneAcousticTelemetry | null): void {
  acousticTelemetry = next;
}
/** Cheap read: loading the electric sound never imports the drone feature or plant. */
export function droneAcousticTelemetry(): DroneAcousticTelemetry | null {
  return acousticTelemetry;
}

export function setDroneRemovalSwitch(handler: ((modId: string, removedAircraftIds: readonly string[]) => void) | null): void {
  removalSwitch = handler;
}

export function droneMeshHook(): DroneMeshMount | null {
  return mesh;
}

export function droneCameraTab(): HTMLElement | null {
  return hooks?.cameraTab?.() ?? null;
}

export function droneHooks(): DroneFeatureHooks | null {
  return hooks;
}

export function loadDroneFeature(): Promise<void> {
  if (disposed) return Promise.reject(new Error("The drone mod was removed."));
  loading ??= import("./droneFeature").then(module => {
    const feature = module as FeatureModule;
    feature.attach({
      setHooks(next) { hooks = next; },
      setMesh(next) { mesh = next; },
    });
  });
  return loading;
}

export function onModRemoved(modId: string, removedAircraftIds: readonly string[] = []): void {
  if (activeId && removedAircraftIds.includes(activeId)) {
    // Release before the asynchronous aircraft switch can take another physics step.
    hooks?.releaseAircraft?.(activeId);
    telemetry = null;
    motorTelemetry = null;
    acousticTelemetry = null;
    waypointRequest = null;
    waypointTelemetry = null;
  }
  const layer = (QUAD_LAYER_IDS as readonly string[]).includes(modId);
  if ((layer || removedAircraftIds.length > 0) && quadAircraftIds().length === 0) {
    disposed = true;
    hooks?.dispose();
    mesh?.dispose();
    hooks = null;
    mesh = null;
    loading = null;
    telemetry = null;
    motorTelemetry = null;
    acousticTelemetry = null;
    refusal = null;
    waypointRequest = null;
    waypointTelemetry = null;
    captureHeld = false;
  }
  if (removedAircraftIds.length > 0) removalSwitch?.(modId, removedAircraftIds);
}

export function onModAdded(modId: string): void {
  if ((QUAD_LAYER_IDS as readonly string[]).includes(modId) || quadAircraftIds().length > 0) disposed = false;
}

export function currentDroneCommand(
  phone: DronePhoneCommand | null,
  desktop: { elevator: number; aileron: number; rudder: number; throttle: number; climb?: number },
): DroneStickCommand {
  if (phone) {
    return {
      pitch: phone.pitch,
      roll: phone.roll,
      vertical: phone.vertical,
      yaw: phone.yaw,
      yawMode: phone.yawMode,
      yawAngleDeg: phone.yawAngleDeg ?? null,
      gimbalPitchDeg: phone.gimbalPitchDeg,
      sport: phone.sport === true,
      shutter: phone.shutter === 1,
      capture360: phone.capture360 === true || captureHeld,
    };
  }
  return {
    pitch: desktop.elevator,
    roll: desktop.aileron,
    yaw: desktop.rudder,
    vertical: desktop.climb ?? 0,
    yawMode: "angularVelocity",
    yawAngleDeg: null,
    gimbalPitchDeg: gimbalTarget,
    sport: false,
    shutter: false,
    capture360: captureHeld,
  };
}
