/**
 * The flight's weather: Manual's snapshot by default, or Live or A date's from
 * @foss-earth/weather once the pilot chooses one and allows sending. In Manual
 * there is no source, no request and no timer; `update` returns at once.
 *
 * The page owns one for the visit, so an aircraft switch keeps its data and
 * its requests. Nothing it does asks for a frame.
 */
import {
  cloudImmersionAt, createWeatherSource, fogScaleHeightMeters, IN_CLOUD_VISIBILITY_METERS, manualWeatherSnapshot, sampleWind,
  type ManualWindState, type WeatherCredit, type WeatherMode, type WeatherSnapshot, type WeatherSource,
  type WeatherSourceOptions, type WeatherStatus,
} from "@foss-earth/weather";
import { readWeatherSettings, WEATHER_SETTING_IDS, type WeatherSettingsValues } from "@foss-earth/weather/settings";
import type { BabylonRuntime } from "foss-earth/runtime";
import type { SettingsRegistry } from "foss-earth/settings";

/** The source needs the position about once a second. */
const UPDATE_INTERVAL_MS = 1000;
const WEATHER_IDS: readonly string[] = Object.values(WEATHER_SETTING_IDS);

/** What the Weather tab draws beyond its settings. Replaced only when something in it changes. */
export interface FlightWeatherPanelState {
  readonly mode: WeatherMode;
  readonly consent: boolean;
  readonly status: WeatherStatus | null;
  readonly credits: readonly WeatherCredit[];
}

export interface FlightWeatherOptions {
  settings: Pick<SettingsRegistry, "get" | "inspect" | "set" | "subscribe">;
  /** The Manual wind the flight starts with. */
  manualWind: ManualWindState;
  /** The sky's instant, read only when the source is due: A date follows its time of day. */
  simTimeMs(): number;
  /** Tests supply the source's fetch and clock. */
  sourceOptions?: Omit<WeatherSourceOptions, "nextRevision" | "onChange">;
}

export interface FlightWeather {
  /** Manual's snapshot, or Live or A date's once its data has arrived. */
  readonly snapshot: WeatherSnapshot;
  readonly settings: WeatherSettingsValues;
  readonly panelState: FlightWeatherPanelState;
  /**
   * The instant the snapshot is sampled at: now in Live, the chosen date at
   * the sky's time of day in A date. Refreshed with the source, once a
   * second; 0 in Manual, whose wind does not change with time.
   */
  readonly dataTimeMs: number;
  /** From the frame: the aircraft's position and the page clock. Returns at once in Manual. */
  update(latDeg: number, lonDeg: number, nowMs: number): void;
  setManualWind(wind: ManualWindState): void;
  /** The pilot allowed sending, in the Weather tab. */
  allow(): void;
  /**
   * Called after the snapshot in use, the settings or the status change, and
   * never while the weather is being created. Returns the unsubscriber.
   */
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

function sameSettings(a: WeatherSettingsValues, b: WeatherSettingsValues): boolean {
  return a.mode === b.mode && a.dateIso === b.dateIso && a.consent === b.consent
    && a.manualTurbulence === b.manualTurbulence && a.turbulence === b.turbulence
    && a.snow === b.snow && a.fog === b.fog && a.clouds === b.clouds && a.precipitation === b.precipitation;
}

export function createFlightWeather(options: FlightWeatherOptions): FlightWeather {
  const { settings } = options;
  // Before anything can change: the source may report its status while being configured.
  const listeners = new Set<() => void>();
  // One revision sequence for Manual's snapshots and the source's.
  let revision = 0;
  const nextRevision = (): number => ++revision;
  const read = (): WeatherSettingsValues =>
    readWeatherSettings(id => settings.get(id), id => settings.inspect(id).provenance);

  let values = read();
  let manualWind: ManualWindState = { ...options.manualWind };
  let manual = manualWeatherSnapshot(nextRevision(), manualWind, values.manualTurbulence);
  let source: WeatherSource | null = null;
  let lastUpdateMs = Number.NEGATIVE_INFINITY;
  let dataTimeMs = 0;
  let panelState: FlightWeatherPanelState = { mode: values.mode, consent: values.consent, status: null, credits: [] };

  const inUse = (): WeatherSnapshot => (values.mode !== "manual" ? source?.snapshot ?? null : null) ?? manual;

  const refreshPanel = (): boolean => {
    const status = source?.status ?? null;
    const credits = inUse().credits;
    if (panelState.mode === values.mode && panelState.consent === values.consent && panelState.status === status
      && panelState.credits === credits) return false;
    panelState = { mode: values.mode, consent: values.consent, status, credits };
    return true;
  };

  const changed = (): void => {
    refreshPanel();
    for (const listener of listeners) listener();
  };

  const configure = (): void => {
    if (values.mode === "manual") {
      source?.dispose();
      source = null;
      dataTimeMs = 0;
      return;
    }
    source ??= createWeatherSource({ ...options.sourceOptions, nextRevision, onChange: changed });
    source.configure({
      mode: values.mode,
      dateIso: values.mode === "date" ? values.dateIso : null,
      consent: values.consent,
      turbulence: values.turbulence,
      // The snow grid is a further request, made only for a pilot who wants snow drawn.
      snow: values.snow,
    });
    dataTimeMs = source.dataTimeMs(options.simTimeMs());
    // Ask at the next frame rather than up to a second later.
    lastUpdateMs = Number.NEGATIVE_INFINITY;
  };

  const follow = (): void => {
    const next = read();
    if (sameSettings(next, values)) return;
    const turbulenceChanged = next.manualTurbulence !== values.manualTurbulence;
    values = next;
    if (turbulenceChanged) manual = manualWeatherSnapshot(nextRevision(), manualWind, values.manualTurbulence);
    configure();
    changed();
  };

  // Subscribed rather than watched: consent given in the panel after a link set it changes only where it came from.
  const stop = settings.subscribe(ids => {
    for (const id of WEATHER_IDS) {
      if (ids.has(id)) {
        follow();
        return;
      }
    }
  });
  configure();
  refreshPanel();

  return {
    get snapshot() { return inUse(); },
    get settings() { return values; },
    get panelState() { return panelState; },
    get dataTimeMs() { return dataTimeMs; },

    update(latDeg, lonDeg, nowMs) {
      if (source === null || nowMs - lastUpdateMs < UPDATE_INTERVAL_MS) return;
      lastUpdateMs = nowMs;
      const simTimeMs = options.simTimeMs();
      // Before the source runs: a snapshot it builds now is sampled at this instant.
      dataTimeMs = source.dataTimeMs(simTimeMs);
      source.update(latDeg, lonDeg, simTimeMs);
    },

    setManualWind(wind) {
      if (wind.windDirectionDeg === manualWind.windDirectionDeg && wind.windSpeedKts === manualWind.windSpeedKts) return;
      manualWind = { windDirectionDeg: wind.windDirectionDeg, windSpeedKts: wind.windSpeedKts };
      manual = manualWeatherSnapshot(nextRevision(), manualWind, values.manualTurbulence);
      if (values.mode === "manual" || source?.snapshot == null) changed();
    },

    allow() {
      settings.set(WEATHER_SETTING_IDS.consent, true);
      follow();
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    dispose() {
      listeners.clear();
      stop();
      source?.dispose();
      source = null;
    },
  };
}

/**
 * Shows the weather's snow on the ground while the pilot has chosen it, in Live
 * or A date with sending allowed. Off, the map does nothing for it. Turning it
 * on builds the terrain's shader at once; the depths fill it in when they
 * arrive. Asks for no frame. Returns the unsubscriber.
 */
export function followSnow(runtime: Pick<BabylonRuntime, "setTerrainSnow">, weather: FlightWeather): () => void {
  const show = (): void => {
    const { snow, mode, consent } = weather.settings;
    const on = snow && mode !== "manual" && consent;
    runtime.setTerrainSnow?.(on, on ? weather.snapshot.snow : null);
  };
  show();
  return weather.subscribe(show);
}

/** The haze and fog the sky is given. */
export interface FlightFog {
  readonly visibilityMeters: number;
  readonly scaleHeightMeters: number;
  readonly groundMeters: number;
}

export interface FogFollower {
  /** Whether the sky has the weather's fog: while not, the frame need not find sea level for it. */
  readonly on: boolean;
  /**
   * From the frame, a few times a second: the aircraft's height and sea
   * level's, in the heights the globe draws, m. Returns at once while off.
   */
  update(altitudeMeters: number, seaLevelMeters: number): void;
  /** Stops following and leaves the sky's fog as it is: it belongs to the visit, as the snow does. */
  dispose(): void;
}

/**
 * Shows the weather's haze and fog while the pilot has chosen it, in Live or A
 * date with sending allowed. Off, the sky has none and its shaders no trace of
 * it. On, before the data arrives the air is as clear as the sky draws anyway,
 * so the shaders change only with the setting. Within a cloud layer at least
 * half covered, visibility ramps smoothly over 80 m from clear air to 150 m fog.
 * Gives the sky only changes, and asks for no frame.
 */
export function followFog(sky: { setFog?(fog: FlightFog | null): void }, weather: FlightWeather): FogFollower {
  // Null until the first look, which gives the sky the state whatever it had.
  let on: boolean | null = null;
  let altitude = Number.NaN;
  let seaLevel = 0;
  // What the sky was last given: compared, so an unchanged frame gives it nothing.
  let visibility = Number.NaN;
  let scaleHeight = Number.NaN;
  let ground = Number.NaN;

  const apply = (): void => {
    if (!on) return;
    const snapshot = weather.snapshot;
    const immersion = Number.isFinite(altitude) ? cloudImmersionAt(snapshot, altitude - seaLevel) : 0;
    const clearVisibility = snapshot.visibilityMeters;
    const clearScaleHeight = fogScaleHeightMeters(snapshot);
    let nextVisibility: number;
    let nextScaleHeight: number;
    if (immersion <= 0) {
      nextVisibility = clearVisibility;
      nextScaleHeight = clearScaleHeight;
    } else if (immersion >= 1) {
      nextVisibility = IN_CLOUD_VISIBILITY_METERS;
      nextScaleHeight = Number.POSITIVE_INFINITY;
    } else {
      // Blend in optical-extinction space (1/vis) and inverse scale height (1/H) for a smooth cloud entry.
      const clearInvVis = clearVisibility > 0 && Number.isFinite(clearVisibility) ? 1 / clearVisibility : 0;
      const blendedInvVis = clearInvVis + immersion * (1 / IN_CLOUD_VISIBILITY_METERS - clearInvVis);
      nextVisibility = blendedInvVis > 0 ? 1 / blendedInvVis : Number.POSITIVE_INFINITY;
      nextScaleHeight = clearScaleHeight / (1 - immersion);
    }
    const nextGround = (Number.isFinite(snapshot.groundMeters) ? snapshot.groundMeters : 0) + seaLevel;
    if (Object.is(nextVisibility, visibility) && Object.is(nextScaleHeight, scaleHeight) && Object.is(nextGround, ground)) return;
    visibility = nextVisibility;
    scaleHeight = nextScaleHeight;
    ground = nextGround;
    sky.setFog?.({ visibilityMeters: visibility, scaleHeightMeters: scaleHeight, groundMeters: ground });
  };

  const follow = (): void => {
    const { fog, mode, consent } = weather.settings;
    const next = fog && mode !== "manual" && consent;
    if (next === on) {
      apply();
      return;
    }
    on = next;
    visibility = scaleHeight = ground = Number.NaN;
    if (on) apply();
    else sky.setFog?.(null);
  };

  follow();
  const stop = weather.subscribe(follow);
  return {
    get on() { return on === true; },
    update(altitudeMeters, seaLevelMeters) {
      if (!on) return;
      altitude = altitudeMeters;
      seaLevel = Number.isFinite(seaLevelMeters) ? seaLevelMeters : 0;
      apply();
    },
    dispose() {
      stop();
    },
  };
}

/** One cloud layer handed to the sky runtime, in globe altitude coordinates. */
export interface FlightCloudLayer {
  baseMeters: number;
  topMeters: number;
  cover: number;
  windNorthMps: number;
  windEastMps: number;
}

export interface FlightClouds {
  readonly layers: readonly FlightCloudLayer[];
  simTimeSec: number;
}

export interface CloudsFollower {
  readonly on: boolean;
  /** Updates cloud layers and drift time each rendered frame while on. Allocates nothing. */
  update(seaLevelMeters: number, simTimeSec: number): void;
  dispose(): void;
}

/**
 * Shows the weather's cloud decks while the pilot has chosen them, in Live or A
 * date with sending allowed. Off, the sky creates no meshes or noise textures.
 * Allocates nothing per frame and never asks for a frame.
 */
export function followClouds(sky: { setClouds?(clouds: FlightClouds | null): void }, weather: FlightWeather): CloudsFollower {
  let on: boolean | null = null;
  let seaLevel = 0;
  let simTime = 0;
  let lastRevision = -1;
  let lastSeaLevel = Number.NaN;
  let lastSimTime = Number.NaN;
  const scratchSlots: [FlightCloudLayer, FlightCloudLayer] = [
    { baseMeters: 0, topMeters: 0, cover: 0, windNorthMps: 0, windEastMps: 0 },
    { baseMeters: 0, topMeters: 0, cover: 0, windNorthMps: 0, windEastMps: 0 },
  ];
  const scratchLayers: FlightCloudLayer[] = [];
  const payload: FlightClouds = { layers: scratchLayers, simTimeSec: 0 };

  const apply = (): void => {
    if (!on) return;
    const snapshot = weather.snapshot;
    if (snapshot.revision === lastRevision && Object.is(seaLevel, lastSeaLevel) && Object.is(simTime, lastSimTime)) return;
    lastRevision = snapshot.revision;
    lastSeaLevel = seaLevel;
    lastSimTime = simTime;
    const src = snapshot.cloudLayers;
    const count = Math.min(2, src.length);
    scratchLayers.length = count;
    for (let i = 0; i < count; i++) {
      const layer = src[i]!;
      const slot = scratchSlots[i]!;
      slot.baseMeters = layer.baseMeters + seaLevel;
      slot.topMeters = layer.topMeters + seaLevel;
      slot.cover = layer.cover;
      slot.windNorthMps = layer.windNorthMps;
      slot.windEastMps = layer.windEastMps;
      scratchLayers[i] = slot;
    }
    payload.simTimeSec = simTime;
    sky.setClouds?.(payload);
  };

  const follow = (): void => {
    const { clouds, mode, consent } = weather.settings;
    const next = clouds && mode !== "manual" && consent;
    if (next === on) {
      apply();
      return;
    }
    on = next;
    lastRevision = -1;
    lastSeaLevel = Number.NaN;
    lastSimTime = Number.NaN;
    if (on) apply();
    else sky.setClouds?.(null);
  };

  follow();
  const stop = weather.subscribe(follow);
  return {
    get on() { return on === true; },
    update(seaLevelMeters, simTimeSec) {
      if (!on) return;
      seaLevel = Number.isFinite(seaLevelMeters) ? seaLevelMeters : 0;
      simTime = Number.isFinite(simTimeSec) ? simTimeSec : 0;
      apply();
    },
    dispose() {
      stop();
    },
  };
}

export interface FlightPrecipitation {
  mmPerHour: number;
  phase: "none" | "rain" | "snow";
  windNorthMps: number;
  windEastMps: number;
  velocityNorthMps: number;
  velocityEastMps: number;
  velocityUpMps: number;
  simTimeSec: number;
}

export interface PrecipitationFollower {
  readonly on: boolean;
  /** Updates precipitation rate, freezing-level phase, wind and velocity. Allocates nothing. */
  update(
    altitudeMeters: number,
    seaLevelMeters: number,
    velocityNorthMps: number,
    velocityEastMps: number,
    velocityUpMps: number,
    simTimeSec: number,
  ): void;
  dispose(): void;
}

/**
 * Shows rain streaks or falling snow while the pilot has chosen them, in Live or
 * A date with sending allowed, below the lowest cloud base and switching phase at
 * the freezing level. Off, the sky creates nothing. Never asks for a frame.
 */
export function followPrecipitation(
  sky: { setPrecipitation?(precip: FlightPrecipitation | null): void },
  weather: FlightWeather,
): PrecipitationFollower {
  let on: boolean | null = null;
  let altitude = Number.NaN;
  let seaLevel = 0;
  let velN = 0;
  let velE = 0;
  let velU = 0;
  let simTime = 0;
  const windOut = { north: 0, east: 0 };
  const payload: FlightPrecipitation = {
    mmPerHour: 0,
    phase: "none",
    windNorthMps: 0,
    windEastMps: 0,
    velocityNorthMps: 0,
    velocityEastMps: 0,
    velocityUpMps: 0,
    simTimeSec: 0,
  };

  const apply = (): void => {
    if (!on) return;
    const snapshot = weather.snapshot;
    const precip = snapshot.precipitation;
    const altMsl = Number.isFinite(altitude) ? altitude - seaLevel : Number.NaN;
    const lowestCloudBase = snapshot.cloudLayers.length > 0 ? snapshot.cloudLayers[0]!.baseMeters : Number.POSITIVE_INFINITY;
    let phase: "none" | "rain" | "snow" = "none";
    if (precip.phase !== "none" && precip.mmPerHour > 0 && !(altMsl > lowestCloudBase)) {
      if (Number.isFinite(altMsl) && Number.isFinite(precip.freezingLevelMeters)) {
        phase = altMsl >= precip.freezingLevelMeters ? "snow" : "rain";
      } else {
        phase = precip.phase;
      }
    }
    if (phase === "none") {
      if (payload.phase !== "none" || payload.mmPerHour !== 0) {
        payload.phase = "none";
        payload.mmPerHour = 0;
        sky.setPrecipitation?.(null);
      }
      return;
    }
    sampleWind(snapshot, Number.isFinite(altMsl) ? altMsl : snapshot.groundMeters, weather.dataTimeMs, windOut);
    payload.mmPerHour = precip.mmPerHour;
    payload.phase = phase;
    payload.windNorthMps = windOut.north;
    payload.windEastMps = windOut.east;
    payload.velocityNorthMps = velN;
    payload.velocityEastMps = velE;
    payload.velocityUpMps = velU;
    payload.simTimeSec = simTime;
    sky.setPrecipitation?.(payload);
  };

  const follow = (): void => {
    const { precipitation, mode, consent } = weather.settings;
    const next = precipitation && mode !== "manual" && consent;
    if (next === on) {
      apply();
      return;
    }
    on = next;
    payload.phase = "none";
    payload.mmPerHour = 0;
    if (on) apply();
    else sky.setPrecipitation?.(null);
  };

  follow();
  const stop = weather.subscribe(follow);
  return {
    get on() { return on === true; },
    update(altitudeMeters, seaLevelMeters, velocityNorthMps, velocityEastMps, velocityUpMps, simTimeSec) {
      if (!on) return;
      altitude = altitudeMeters;
      seaLevel = Number.isFinite(seaLevelMeters) ? seaLevelMeters : 0;
      velN = Number.isFinite(velocityNorthMps) ? velocityNorthMps : 0;
      velE = Number.isFinite(velocityEastMps) ? velocityEastMps : 0;
      velU = Number.isFinite(velocityUpMps) ? velocityUpMps : 0;
      simTime = Number.isFinite(simTimeSec) ? simTimeSec : 0;
      apply();
    },
    dispose() {
      stop();
    },
  };
}
