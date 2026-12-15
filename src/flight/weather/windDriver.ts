/**
 * Writes the weather's wind and turbulence into JSBSim, from the frame, or
 * from a weather change while the aircraft rests and no frame is drawn, and
 * never from inside a physics step.
 *
 * - The mean wind is sampled at the aircraft's height at most five times a
 *   second, or at once after a climb or descent of more than 15 m. Each
 *   component is written only when it has moved at least 0.1 m/s from what
 *   was last written. A wind the same everywhere, such as Manual's, is
 *   sampled only when the snapshot changes.
 * - Turbulence is written only when the snapshot's revision changes, or when
 *   it is held or let go. It is held at zero while `holdTurbulence` says so:
 *   while terrain contact withholds support, height above ground means
 *   nothing; and an aircraft that could rest would otherwise never stop
 *   moving.
 *
 * JSBSim starts calm and smooth, so a flight in Manual's default calm, smooth
 * air writes nothing at all.
 */
import { sampleWind, type WeatherSnapshot } from "@foss-earth/weather";

const FEET_PER_METER = 1 / 0.3048;

/** The longest the driver goes without sampling a wind that varies, in ms. */
export const WIND_SAMPLE_INTERVAL_MS = 200;
/** A climb or descent of more than this, in metres, is sampled at once. */
export const WIND_SAMPLE_HEIGHT_METERS = 15;
/** The least change in a wind component, in m/s, worth a write. */
export const WIND_WRITE_STEP_MPS = 0.1;
/** A resting aircraft wakes for a change in the mean wind of at least this, in m/s. Turbulence never wakes it. */
export const REST_WAKING_WIND_CHANGE_MPS = 1;

export const WIND_PROPERTIES = {
  north: "atmosphere/wind-north-fps",
  east: "atmosphere/wind-east-fps",
  turbulenceType: "atmosphere/turb-type",
  windAt20ft: "atmosphere/turbulence/milspec/windspeed_at_20ft_AGL-fps",
  severity: "atmosphere/turbulence/milspec/severity",
  randomSeed: "simulation/randomseed",
} as const;

/** JSBSim's Tustin form of the MIL-F-8785C model. */
const TUSTIN = 4;

export interface WindDriverOptions {
  /** The flight's JSBSim. */
  sdk: { setPropertyValue(name: string, value: number): void };
  /** The weather in use and the instant its data is sampled at. */
  weather: { readonly snapshot: WeatherSnapshot; readonly dataTimeMs: number };
  /** Turbulence is zero while this is true. Asked only while the snapshot has turbulence. */
  holdTurbulence(): boolean;
}

export interface WindDriver {
  /**
   * Once a frame, outside the physics step, and on a weather change while the
   * aircraft rests: the aircraft's height above mean sea level and the page clock.
   */
  update(heightMslMeters: number, nowMs: number): void;
  /**
   * A reset or a restored state may carry an older wind: the next update
   * writes the wind again. Costs nothing until then, so a physics listener
   * may call it.
   */
  reapply(): void;
  /** The aircraft has come to rest: remember the mean wind it rests in. */
  noteRest(): void;
  /** Whether the mean wind has changed by at least 1 m/s since `noteRest`. */
  windMovedSinceRest(): boolean;
  /** The mean wind last written, m/s toward north and east. Read it; do not keep it. */
  readonly wind: Readonly<{ north: number; east: number }>;
}

/** Smaller changes are rounding, in m/s: the sine of 180° is not quite zero. */
const ROUNDING_MPS = 1e-6;

/** Whether a component's change is worth a write: any real change in a new snapshot, as a Manual wind is what the pilot set. */
function moved(change: number, exact: boolean): boolean {
  return Math.abs(change) >= (exact ? ROUNDING_MPS : WIND_WRITE_STEP_MPS);
}

/** Whether the wind is the same at every height and time, so that sampling again finds nothing new. */
function uniformWind(snapshot: WeatherSnapshot): boolean {
  const wind = snapshot.wind;
  return wind.heightsMeters.length <= 1 && !(wind.roughnessMeters > 0) && !(wind.hoursMs[1] > wind.hoursMs[0]);
}

export function createWindDriver(options: WindDriverOptions): WindDriver {
  const { sdk, weather } = options;
  // What JSBSim holds: it starts calm and smooth.
  const wind = { north: 0, east: 0 };
  const sample = { north: 0, east: 0 };
  let written = false;
  let reapplyDue = false;
  let revision = Number.NaN;
  let uniform = false;
  let sampledAtMs = Number.NEGATIVE_INFINITY;
  let sampledHeight = Number.NaN;

  let tustin = false;
  let severity = 0;
  let windAt20ftMps = 0;
  let turbulenceHeld = false;

  let restNorth = 0;
  let restEast = 0;

  const writeComponent = (name: string, value: number): void => {
    sdk.setPropertyValue(name, value * FEET_PER_METER);
    written = true;
  };

  /** The turbulence the snapshot asks for, or none while held. */
  const applyTurbulence = (snapshot: WeatherSnapshot, held: boolean, newRevision: boolean): void => {
    turbulenceHeld = held;
    const wanted = held ? 0 : snapshot.turbulence.severity;
    if (wanted === 0) {
      // An index of zero turns either JSBSim model off; its other values may stay.
      if (severity !== 0) sdk.setPropertyValue(WIND_PROPERTIES.severity, 0);
      severity = 0;
      return;
    }
    const turningOn = severity === 0;
    if (!tustin) {
      sdk.setPropertyValue(WIND_PROPERTIES.turbulenceType, TUSTIN);
      tustin = true;
    }
    const at20ft = snapshot.turbulence.windAt20ftMps;
    if (at20ft !== windAt20ftMps) {
      sdk.setPropertyValue(WIND_PROPERTIES.windAt20ft, at20ft * FEET_PER_METER);
      windAt20ftMps = at20ft;
    }
    if (wanted !== severity) {
      sdk.setPropertyValue(WIND_PROPERTIES.severity, wanted);
      severity = wanted;
    }
    // The same snapshot gives the same gusts.
    if (newRevision || turningOn) sdk.setPropertyValue(WIND_PROPERTIES.randomSeed, snapshot.revision);
  };

  return {
    wind,

    update(heightMslMeters, nowMs) {
      const snapshot = weather.snapshot;
      const newRevision = snapshot.revision !== revision;
      if (newRevision) {
        revision = snapshot.revision;
        uniform = uniformWind(snapshot);
      }
      const held = snapshot.turbulence.severity !== 0 && options.holdTurbulence();
      if (newRevision || held !== turbulenceHeld) applyTurbulence(snapshot, held, newRevision);

      const exact = newRevision || reapplyDue;
      if (!exact && (uniform || (nowMs - sampledAtMs < WIND_SAMPLE_INTERVAL_MS
        && Math.abs(heightMslMeters - sampledHeight) <= WIND_SAMPLE_HEIGHT_METERS))) return;
      sampledAtMs = nowMs;
      sampledHeight = heightMslMeters;
      sampleWind(snapshot, heightMslMeters, weather.dataTimeMs, sample);
      // A restored state may hold anything once a wind has been written; until then, JSBSim's calm.
      const rewrite = reapplyDue && written;
      reapplyDue = false;
      if (rewrite || moved(sample.north - wind.north, exact)) {
        wind.north = sample.north;
        writeComponent(WIND_PROPERTIES.north, wind.north);
      }
      if (rewrite || moved(sample.east - wind.east, exact)) {
        wind.east = sample.east;
        writeComponent(WIND_PROPERTIES.east, wind.east);
      }
    },

    reapply() { reapplyDue = true; },

    noteRest() {
      restNorth = wind.north;
      restEast = wind.east;
    },

    windMovedSinceRest() {
      const north = wind.north - restNorth;
      const east = wind.east - restEast;
      return north * north + east * east >= REST_WAKING_WIND_CHANGE_MPS * REST_WAKING_WIND_CHANGE_MPS;
    },
  };
}
