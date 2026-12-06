import type { JSBSimSdk, PropertyBatch } from "@felipegalind0/jsbsim";
import { metresPerDegree } from "@0sfs/ground-contact/collisionGeometry";
import {
  C172_WING_LEVEL_CAPABILITIES,
  C172_WING_LEVEL_PROFILE_ID,
  type SitlJsonTruthPayloadV1,
} from "../physics/controllerStepFixture";
import {
  CONTROLLER_CONTRACT_VERSION,
  type ControllerPreStepSample,
  type ControllerSignalValue,
  type PhysicsStepToken,
} from "../physics/stepContract";

const METERS_PER_FOOT = 0.3048;
const TWO_PI = Math.PI * 2;

/**
 * Structural-frame location of the C172P pilot eyepoint (`c172p.xml` EYEPOINT),
 * where JSBSim evaluates `accelerations/a-pilot-{x,y,z}-ft_sec2`.
 */
export const C172_PILOT_SENSOR_LOCATION_IN = {
  x: 37,
  y: 0,
  z: 48,
} as const;

export const C172_TRUTH_REQUIRED_PROPERTIES = [
  "simulation/sim-time-sec",
  "position/lat-geod-deg",
  "position/long-gc-deg",
  "position/h-sl-ft",
  "velocities/v-north-fps",
  "velocities/v-east-fps",
  "velocities/v-down-fps",
  "attitude/phi-rad",
  "attitude/theta-rad",
  "attitude/psi-rad",
  "velocities/p-rad_sec",
  "velocities/q-rad_sec",
  "velocities/r-rad_sec",
  "accelerations/a-pilot-x-ft_sec2",
  "accelerations/a-pilot-y-ft_sec2",
  "accelerations/a-pilot-z-ft_sec2",
  "velocities/ve-fps",
] as const;

const IDX_SIM_TIME = 0;
const IDX_LAT_GEOD = 1;
const IDX_LON_GC = 2;
const IDX_ALT_FT = 3;
const IDX_V_NORTH_FPS = 4;
const IDX_V_EAST_FPS = 5;
const IDX_V_DOWN_FPS = 6;
const IDX_PHI_RAD = 7;
const IDX_THETA_RAD = 8;
const IDX_PSI_RAD = 9;
const IDX_P_RAD_S = 10;
const IDX_Q_RAD_S = 11;
const IDX_R_RAD_S = 12;
const IDX_AX_PILOT_FPS2 = 13;
const IDX_AY_PILOT_FPS2 = 14;
const IDX_AZ_PILOT_FPS2 = 15;
const IDX_VE_FPS = 16;

export const C172_CONTROLLER_REQUIRED_PROPERTIES = [
  "attitude/phi-rad",
  "velocities/p-rad_sec",
  "fcs/aileron-cmd-norm",
] as const;

export const C172_CONTROLLER_OPTIONAL_PROPERTIES = [
  "fcs/left-aileron-pos-norm",
  "fcs/right-aileron-pos-norm",
] as const;

export type PropertyProbeSdk = Pick<JSBSimSdk, "getPropertyValue">
  & Partial<Pick<JSBSimSdk, "createPropertyBatch" | "getPropertyCatalog" | "getSimTime">>;

export class MissingRequiredPropertiesError extends Error {
  readonly missing: readonly string[];

  constructor(missing: readonly string[], context = "simulator sampler") {
    super(`Cannot initialize ${context}: missing required JSBSim properties: ${missing.join(", ")}.`);
    this.name = "MissingRequiredPropertiesError";
    this.missing = [...missing];
  }
}

export class NonFinitePropertyError extends Error {
  readonly property: string;
  readonly value: number;

  constructor(property: string, value: number, context = "simulator sampler") {
    super(`Non-finite reading from ${context} property "${property}": ${String(value)}.`);
    this.name = "NonFinitePropertyError";
    this.property = property;
    this.value = value;
  }
}

/**
 * Immutable geodetic reference origin for local NED displacement.
 * Latitude is WGS84 geodetic; altitude uses JSBSim's MSL datum (`h-sl-ft`).
 */
export interface GeodeticOrigin {
  readonly latDeg: number;
  readonly lonDeg: number;
  readonly altMeters: number;
}

export interface GeographicTruth {
  readonly latGeodDeg: number;
  readonly lonGcDeg: number;
  readonly altMslMeters: number;
}

export interface AutopilotTruthTiming {
  /** Authoritative accepted step count within the session/generation. */
  readonly step: number;
  /** Fixed physics step size in seconds (`1 / physicsHz`). */
  readonly dtSec: number;
  /** Optional session/controller generation identifier. */
  readonly generation?: number;
  /**
   * Native `sdk.getSimTime()` captured when the session started at `step = 0`.
   * Defaults to 0 when omitted.
   */
  readonly nativeSimTimeOriginSec?: number;
}

export interface AutopilotTruthSession extends AutopilotTruthTiming {
  readonly origin: GeodeticOrigin;
  /** Maximum allowed mismatch between `step * dtSec` and native sim time before flagging discontinuity. */
  readonly clockToleranceSec?: number;
}

/**
 * Complete SI NED (earth) and FRD (body) truth sample read at an accepted
 * physics step boundary, before render interpolation.
 */
export interface AutopilotTruthSample {
  readonly version: 1;
  /** Authoritative simulation timestamp in seconds: `step * dtSec`. */
  readonly timestamp: number;
  readonly step: number;
  readonly dtSec: number;
  readonly generation: number;
  /** Native JSBSim `simulation/sim-time-sec` for clock-reset detection. */
  readonly nativeSimTimeSec: number;
  readonly nativeTimeDeltaSec: number;
  readonly clockDriftSec: number;
  readonly clockDiscontinuity: boolean;
  readonly origin: GeodeticOrigin;
  readonly geographic: GeographicTruth;
  /** Local NED position [north, east, down] in metres relative to `origin`. */
  readonly positionNedMeters: readonly [north: number, east: number, down: number];
  /** Earth-frame NED velocity [vNorth, vEast, vDown] in m/s. */
  readonly velocityNedMps: readonly [vNorth: number, vEast: number, vDown: number];
  /** Euler attitude [roll, pitch, yaw] in radians (yaw wrapped to (-π, π]). */
  readonly attitudeRad: readonly [roll: number, pitch: number, yaw: number];
  /** Body-frame FRD angular rate [p, q, r] in rad/s (roll right, pitch up, yaw right). */
  readonly gyroFrdRadS: readonly [p: number, q: number, r: number];
  /** Body-frame FRD specific force [ax, ay, az] in m/s² at the pilot eyepoint (stationary level ≈ [0, 0, -9.81]). */
  readonly accelBodyFrdMps2: readonly [ax: number, ay: number, az: number];
  /** Equivalent airspeed (EAS) in m/s from `velocities/ve-fps`. */
  readonly airspeedEasMps: number;
}

export interface C172TruthSamplerOptions {
  /**
   * Immutable startup geodetic origin. When omitted, captured once from the
   * simulator's validated current geodetic position at sampler creation.
   */
  readonly origin?: GeodeticOrigin;
  /**
   * Native `simTimeSec` corresponding to session `step = 0`. Defaults to the
   * validated native sim time at sampler creation.
   */
  readonly nativeSimTimeOriginSec?: number;
  /** Allowed mismatch between `step * dtSec` and native clock delta before flagging discontinuity. */
  readonly clockToleranceSec?: number;
}

export interface C172TruthSampler {
  readonly origin: GeodeticOrigin;
  readonly nativeSimTimeOriginSec: number;
  read(timing: Pick<PhysicsStepToken, "step" | "dtSec" | "generation"> | AutopilotTruthTiming): AutopilotTruthSample;
  dispose(): void;
}

function normalizePropertyPath(path: string): string {
  return path.trim().replace(/^\/+/, "").replace(/\[0\]/g, "");
}

function parseCatalogPath(entry: string): string {
  return normalizePropertyPath(entry.trim().replace(/\s+\([RW]+\)$/, ""));
}

/**
 * Validates that every required property exists in the loaded JSBSim property
 * tree. Missing properties throw `MissingRequiredPropertiesError` rather than
 * silently reading as zero.
 */
export function validateRequiredProperties(
  sdk: PropertyProbeSdk,
  requiredPaths: readonly string[],
  context = "simulator sampler",
): PropertyBatch | null {
  const missing = new Set<string>();
  let batch: PropertyBatch | null = null;
  let verified = false;

  if (typeof sdk.getPropertyCatalog === "function") {
    const catalog = new Set(sdk.getPropertyCatalog().map(parseCatalogPath));
    for (const path of requiredPaths) {
      if (!catalog.has(normalizePropertyPath(path))) missing.add(path);
    }
    verified = true;
  }

  if (typeof sdk.createPropertyBatch === "function") {
    batch = sdk.createPropertyBatch(requiredPaths, { create: false });
    for (const path of batch.missing) missing.add(path);
    verified = true;
  }

  if (!verified) {
    throw new Error(
      `Cannot initialize ${context}: SDK exposes neither getPropertyCatalog() nor createPropertyBatch() to verify required properties.`,
    );
  }

  if (missing.size > 0) {
    batch?.dispose();
    throw new MissingRequiredPropertiesError(
      requiredPaths.filter(path => missing.has(path)),
      context,
    );
  }

  return batch;
}

/** Wraps a longitude difference in degrees into [-180, 180) across the antimeridian. */
export function wrapLongitudeDeltaDeg(deltaDeg: number): number {
  const wrapped = ((((deltaDeg + 180) % 360) + 360) % 360) - 180;
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

/** Wraps an angle in radians into (-π, π]. */
export function wrapRadiansSigned(rad: number): number {
  let wrapped = ((((rad + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
  if (wrapped <= -Math.PI) wrapped += TWO_PI;
  if (Math.abs(wrapped) < 1e-15) return 0;
  return wrapped;
}

export function validateGeodeticOrigin(origin: GeodeticOrigin): GeodeticOrigin {
  if (
    !Number.isFinite(origin.latDeg)
    || Math.abs(origin.latDeg) > 90
    || !Number.isFinite(origin.lonDeg)
    || Math.abs(origin.lonDeg) > 180
    || !Number.isFinite(origin.altMeters)
  ) {
    throw new Error(
      `Invalid geodetic origin: latDeg=${origin.latDeg}, lonDeg=${origin.lonDeg}, altMeters=${origin.altMeters}.`,
    );
  }
  return Object.freeze({
    latDeg: origin.latDeg,
    lonDeg: origin.lonDeg,
    altMeters: origin.altMeters,
  });
}

/**
 * Converts a geodetic position to local NED displacement [north, east, down]
 * in metres relative to an immutable WGS84 origin.
 */
export function geodeticToLocalNedMeters(
  origin: GeodeticOrigin,
  point: { readonly latDeg: number; readonly lonDeg: number; readonly altMeters: number },
): readonly [north: number, east: number, down: number] {
  const scale = metresPerDegree(origin.latDeg);
  const north = (point.latDeg - origin.latDeg) * scale.lat;
  const east = wrapLongitudeDeltaDeg(point.lonDeg - origin.lonDeg) * scale.lon;
  const down = origin.altMeters - point.altMeters;
  return [
    Object.is(north, -0) ? 0 : north,
    Object.is(east, -0) ? 0 : east,
    Object.is(down, -0) ? 0 : down,
  ];
}

function readValidatedValues(
  sdk: PropertyProbeSdk,
  paths: readonly string[],
  batch: PropertyBatch | null,
  buffer: Float64Array,
  context: string,
): Float64Array {
  if (batch) {
    batch.read(buffer);
  } else {
    for (let i = 0; i < paths.length; i += 1) {
      buffer[i] = sdk.getPropertyValue(paths[i]!);
    }
  }
  for (let i = 0; i < paths.length; i += 1) {
    const value = buffer[i]!;
    if (!Number.isFinite(value)) {
      throw new NonFinitePropertyError(paths[i]!, value, context);
    }
  }
  return buffer;
}

function buildTruthSample(
  values: Float64Array,
  sdk: PropertyProbeSdk,
  origin: GeodeticOrigin,
  nativeSimTimeOriginSec: number,
  timing: AutopilotTruthTiming,
  clockToleranceSec?: number,
): AutopilotTruthSample {
  if (!Number.isInteger(timing.step) || timing.step < 0) {
    throw new Error(`Invalid truth sample step index: ${String(timing.step)}.`);
  }
  if (!Number.isFinite(timing.dtSec) || timing.dtSec <= 0) {
    throw new Error(`Invalid truth sample dtSec: ${String(timing.dtSec)}.`);
  }
  const timestamp = timing.step * timing.dtSec;
  const nativeFromApi = typeof sdk.getSimTime === "function" ? sdk.getSimTime() : values[IDX_SIM_TIME]!;
  if (!Number.isFinite(nativeFromApi)) {
    throw new NonFinitePropertyError("simulation/sim-time-sec", nativeFromApi, "C172P truth sampler");
  }
  const nativeTimeDeltaSec = nativeFromApi - nativeSimTimeOriginSec;
  const clockDriftSec = nativeTimeDeltaSec - timestamp;
  const tolerance = clockToleranceSec ?? Math.max(1e-5, timing.dtSec * 0.25);

  const latGeodDeg = values[IDX_LAT_GEOD]!;
  const lonGcDeg = values[IDX_LON_GC]!;
  const altMslMeters = values[IDX_ALT_FT]! * METERS_PER_FOOT;
  const positionNedMeters = geodeticToLocalNedMeters(origin, {
    latDeg: latGeodDeg,
    lonDeg: lonGcDeg,
    altMeters: altMslMeters,
  });

  return {
    version: 1,
    timestamp,
    step: timing.step,
    dtSec: timing.dtSec,
    generation: timing.generation ?? 1,
    nativeSimTimeSec: nativeFromApi,
    nativeTimeDeltaSec,
    clockDriftSec,
    clockDiscontinuity: Math.abs(clockDriftSec) > tolerance,
    origin,
    geographic: {
      latGeodDeg,
      lonGcDeg,
      altMslMeters,
    },
    positionNedMeters,
    velocityNedMps: [
      values[IDX_V_NORTH_FPS]! * METERS_PER_FOOT,
      values[IDX_V_EAST_FPS]! * METERS_PER_FOOT,
      values[IDX_V_DOWN_FPS]! * METERS_PER_FOOT,
    ],
    attitudeRad: [
      values[IDX_PHI_RAD]!,
      values[IDX_THETA_RAD]!,
      wrapRadiansSigned(values[IDX_PSI_RAD]!),
    ],
    gyroFrdRadS: [
      values[IDX_P_RAD_S]!,
      values[IDX_Q_RAD_S]!,
      values[IDX_R_RAD_S]!,
    ],
    accelBodyFrdMps2: [
      values[IDX_AX_PILOT_FPS2]! * METERS_PER_FOOT,
      values[IDX_AY_PILOT_FPS2]! * METERS_PER_FOOT,
      values[IDX_AZ_PILOT_FPS2]! * METERS_PER_FOOT,
    ],
    airspeedEasMps: values[IDX_VE_FPS]! * METERS_PER_FOOT,
  };
}

/**
 * Creates a reusable C172P SI NED/FRD truth sampler backed by one validated
 * native `PropertyBatch`. Fails fast if any required property is absent.
 */
export function createC172TruthSampler(
  sdk: PropertyProbeSdk,
  options: C172TruthSamplerOptions = {},
): C172TruthSampler {
  const batch = validateRequiredProperties(sdk, C172_TRUTH_REQUIRED_PROPERTIES, "C172P truth sampler");
  const buffer = new Float64Array(C172_TRUTH_REQUIRED_PROPERTIES.length);
  let disposed = false;

  const initialValues = readValidatedValues(
    sdk,
    C172_TRUTH_REQUIRED_PROPERTIES,
    batch,
    buffer,
    "C172P truth sampler",
  );
  const origin = validateGeodeticOrigin(options.origin ?? {
    latDeg: initialValues[IDX_LAT_GEOD]!,
    lonDeg: initialValues[IDX_LON_GC]!,
    altMeters: initialValues[IDX_ALT_FT]! * METERS_PER_FOOT,
  });
  const nativeSimTimeOriginSec = options.nativeSimTimeOriginSec
    ?? (typeof sdk.getSimTime === "function" ? sdk.getSimTime() : initialValues[IDX_SIM_TIME]!);
  if (!Number.isFinite(nativeSimTimeOriginSec)) {
    batch?.dispose();
    throw new NonFinitePropertyError("simulation/sim-time-sec", nativeSimTimeOriginSec, "C172P truth sampler");
  }

  return {
    origin,
    nativeSimTimeOriginSec,
    read(timing): AutopilotTruthSample {
      if (disposed) throw new Error("This C172P truth sampler has been disposed.");
      const values = readValidatedValues(
        sdk,
        C172_TRUTH_REQUIRED_PROPERTIES,
        batch,
        buffer,
        "C172P truth sampler",
      );
      const effectiveNativeOrigin =
        "nativeSimTimeOriginSec" in timing && timing.nativeSimTimeOriginSec !== undefined
          ? timing.nativeSimTimeOriginSec
          : nativeSimTimeOriginSec;
      return buildTruthSample(
        values,
        sdk,
        origin,
        effectiveNativeOrigin,
        timing,
        options.clockToleranceSec,
      );
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      batch?.dispose();
    },
  };
}

/**
 * One-shot validated SI NED/FRD truth read at an accepted step boundary.
 * For repeated stepping, prefer `createC172TruthSampler(sdk, ...)` to reuse
 * the resolved property batch.
 */
export function readAutopilotTruth(
  sdk: PropertyProbeSdk,
  session: AutopilotTruthSession,
): AutopilotTruthSample {
  const sampler = createC172TruthSampler(sdk, {
    origin: session.origin,
    nativeSimTimeOriginSec: session.nativeSimTimeOriginSec ?? 0,
    clockToleranceSec: session.clockToleranceSec,
  });
  try {
    return sampler.read(session);
  } finally {
    sampler.dispose();
  }
}

/** Projects a validated truth sample to the v1 ArduPilot JSON SITL payload. */
export function toSitlJsonTruthPayload(sample: AutopilotTruthSample): SitlJsonTruthPayloadV1 {
  const numbers = [
    sample.timestamp,
    ...sample.gyroFrdRadS,
    ...sample.accelBodyFrdMps2,
    ...sample.positionNedMeters,
    ...sample.velocityNedMps,
    ...sample.attitudeRad,
    sample.airspeedEasMps,
  ];
  for (const value of numbers) {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot serialize SITL JSON truth with non-finite value: ${String(value)}.`);
    }
  }
  return {
    timestamp: sample.timestamp,
    imu: {
      gyro: [...sample.gyroFrdRadS],
      accel_body: [...sample.accelBodyFrdMps2],
    },
    position: [...sample.positionNedMeters],
    velocity: [...sample.velocityNedMps],
    attitude: [...sample.attitudeRad],
    airspeed: sample.airspeedEasMps,
  };
}

/** Serializes a validated truth sample as a single LF-bracketed SITL JSON frame. */
export function formatSitlJsonTruthFrame(sample: AutopilotTruthSample): string {
  return `\n${JSON.stringify(toSitlJsonTruthPayload(sample))}\n`;
}

export interface C172ControllerSampler {
  readonly capabilities: readonly string[];
  /**
   * Reads a versioned pre-step sample for the C172P wing-level controller
   * contract. Optional surface-position signals are omitted when absent.
   */
  readPreStepSample(token: PhysicsStepToken, pilotRollNorm: number): ControllerPreStepSample;
  dispose(): void;
}

/**
 * Creates a validated C172P pre-step signal sampler for the v1 local controller
 * contract (`pilot.roll`, `attitude.bankRad`, `body.rollRateRadS`, plus optional
 * actual aileron surface readbacks when available).
 */
export function createC172ControllerSampler(sdk: PropertyProbeSdk): C172ControllerSampler {
  const requiredBatch = validateRequiredProperties(
    sdk,
    C172_CONTROLLER_REQUIRED_PROPERTIES,
    "C172P controller sampler",
  );
  const requiredBuffer = new Float64Array(C172_CONTROLLER_REQUIRED_PROPERTIES.length);

  let optionalBatch: PropertyBatch | null = null;
  const availableOptional = new Set<string>();
  if (typeof sdk.createPropertyBatch === "function") {
    optionalBatch = sdk.createPropertyBatch(C172_CONTROLLER_OPTIONAL_PROPERTIES, { create: false });
    const missingOptional = new Set(optionalBatch.missing);
    for (const path of C172_CONTROLLER_OPTIONAL_PROPERTIES) {
      if (!missingOptional.has(path)) availableOptional.add(path);
    }
  } else if (typeof sdk.getPropertyCatalog === "function") {
    const catalog = new Set(sdk.getPropertyCatalog().map(parseCatalogPath));
    for (const path of C172_CONTROLLER_OPTIONAL_PROPERTIES) {
      if (catalog.has(normalizePropertyPath(path))) availableOptional.add(path);
    }
  }
  const optionalBuffer = new Float64Array(C172_CONTROLLER_OPTIONAL_PROPERTIES.length);
  let disposed = false;

  return {
    capabilities: C172_WING_LEVEL_CAPABILITIES,
    readPreStepSample(token: PhysicsStepToken, pilotRollNorm: number): ControllerPreStepSample {
      if (disposed) throw new Error("This C172P controller sampler has been disposed.");
      if (!Number.isFinite(pilotRollNorm)) {
        throw new NonFinitePropertyError("pilot.roll", pilotRollNorm, "C172P controller sampler");
      }
      const req = readValidatedValues(
        sdk,
        C172_CONTROLLER_REQUIRED_PROPERTIES,
        requiredBatch,
        requiredBuffer,
        "C172P controller sampler",
      );
      const signals: Record<string, ControllerSignalValue> = {
        "pilot.roll": {
          value: pilotRollNorm,
          unit: "norm",
          frame: "pilot-input",
          sign: "positive-right",
        },
        "attitude.bankRad": {
          value: req[0]!,
          unit: "rad",
          frame: "earth-ned",
          sign: "positive-right",
        },
        "body.rollRateRadS": {
          value: req[1]!,
          unit: "rad/s",
          frame: "body-frd",
          sign: "positive-right",
        },
      };

      if (availableOptional.size > 0) {
        if (optionalBatch) optionalBatch.read(optionalBuffer);
        else {
          for (let i = 0; i < C172_CONTROLLER_OPTIONAL_PROPERTIES.length; i += 1) {
            const path = C172_CONTROLLER_OPTIONAL_PROPERTIES[i]!;
            optionalBuffer[i] = availableOptional.has(path) ? sdk.getPropertyValue(path) : Number.NaN;
          }
        }
        const left = optionalBuffer[0]!;
        const right = optionalBuffer[1]!;
        if (availableOptional.has("fcs/left-aileron-pos-norm") && Number.isFinite(left)) {
          signals["surface.leftAileronNorm"] = {
            value: left,
            unit: "norm",
            frame: "aircraft-actuator",
            sign: "positive-right",
          };
        }
        if (availableOptional.has("fcs/right-aileron-pos-norm") && Number.isFinite(right)) {
          signals["surface.rightAileronNorm"] = {
            value: right,
            unit: "norm",
            frame: "aircraft-actuator",
            sign: "positive-right",
          };
        }
      }

      return {
        version: CONTROLLER_CONTRACT_VERSION,
        aircraftId: "cessna-172",
        profileId: C172_WING_LEVEL_PROFILE_ID,
        capabilities: C172_WING_LEVEL_CAPABILITIES,
        token,
        generation: token.generation,
        step: token.step,
        simTimeSec: token.simTimeSec,
        dtSec: token.dtSec,
        signals,
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      requiredBatch?.dispose();
      optionalBatch?.dispose();
    },
  };
}
