import { createSettingsRegistry } from "@g-ai/tabs-ui/settings";
import { WEATHER_PARAMETERS, WEATHER_SETTING_IDS } from "@foss-earth/weather/settings";
import { describe, expect, it, vi } from "vitest";
import { IN_CLOUD_VISIBILITY_METERS, manualWeatherSnapshot, type WeatherSnapshot } from "@foss-earth/weather";
import type { WeatherSettingsValues } from "@foss-earth/weather/settings";
import { createFlightWeather, followClouds, followFog, followPrecipitation, followSnow, type FlightWeather } from "./flightWeather";

const ids = WEATHER_SETTING_IDS;
const NOW = Date.UTC(2026, 11, 6, 21, 10);

function setup(query = "") {
  const settings = createSettingsRegistry({ searchParams: new URLSearchParams(query) });
  settings.register(WEATHER_PARAMETERS);
  const sent: { url: string; signal: AbortSignal }[] = [];
  let changes = 0;
  const weather = createFlightWeather({
    settings,
    manualWind: { windDirectionDeg: 270, windSpeedKts: 20 },
    simTimeMs: () => NOW,
    sourceOptions: {
      fetch: (url, init) => {
        sent.push({ url, signal: init.signal });
        return new Promise(() => {});
      },
      nowMs: () => NOW,
      scheduleIdle: task => task(),
    },
  });
  weather.subscribe(() => { changes += 1; });
  return { settings, weather, sent, changes: () => changes };
}

/** A minute of frames at 60 Hz. */
function fly(weather: ReturnType<typeof setup>["weather"]): void {
  for (let frame = 0; frame < 3600; frame++) weather.update(44.88, -93.22, 1000 + frame * (1000 / 60));
}

describe("the flight's weather", () => {
  it("is Manual's by default, and sends nothing however long the flight", () => {
    const { weather, sent } = setup();
    fly(weather);
    expect(sent).toEqual([]);
    expect(weather.settings).toMatchObject({ mode: "manual", consent: false, manualTurbulence: "off", turbulence: false });
    expect(weather.snapshot).toMatchObject({ mode: "manual", cell: null, turbulence: { severity: 0 } });
    expect(weather.snapshot.wind.east[0][0]).toBeCloseTo(20 * 1852 / 3600, 4);
    expect(weather.panelState).toEqual({ mode: "manual", consent: false, status: null, credits: [] });
  });

  it("sends nothing in Live until the pilot allows it, and keeps Manual's wind meanwhile", () => {
    const { settings, weather, sent } = setup();
    settings.set(ids.mode, "live");
    fly(weather);
    expect(sent).toEqual([]);
    expect(weather.panelState).toMatchObject({ mode: "live", consent: false, status: { state: "needs-consent" } });
    expect(weather.snapshot.mode).toBe("manual");
    weather.allow();
    expect(settings.get(ids.consent)).toBe(true);
    weather.update(44.88, -93.22, 100_000);
    expect(sent).toHaveLength(1);
    expect(new URL(sent[0]!.url).searchParams.get("latitude")).toBe("45.00");
    expect(weather.panelState).toMatchObject({ consent: true, status: { state: "loading" } });
    expect(weather.snapshot.mode).toBe("manual");
  });

  it("does not take consent from a link", () => {
    const { weather, sent } = setup(`set.${ids.mode}=live&set.${ids.consent}=on`);
    fly(weather);
    expect(sent).toEqual([]);
    expect(weather.panelState).toMatchObject({ mode: "live", consent: false });
  });

  it("asks the source at most once a second", () => {
    const { settings, weather, sent } = setup();
    settings.set(ids.mode, "date");
    settings.set(ids.date, "1900-01-01");
    weather.allow();
    fly(weather);
    // A date it cannot serve: nothing sent, and the reason shown.
    expect(sent).toEqual([]);
    expect(weather.panelState.status).toMatchObject({ state: "error", message: expect.stringMatching(/1950-01-01/) });
    settings.set(ids.date, "1995-01-15");
    weather.update(44.88, -93.22, 200_000);
    weather.update(44.88, -93.22, 200_500);
    expect(sent).toHaveLength(1);
    expect(new URL(sent[0]!.url).searchParams.get("models")).toBe("era5");
  });

  it("drops the source on the way back to Manual, aborting its request", () => {
    const { settings, weather, sent } = setup();
    settings.set(ids.mode, "live");
    weather.allow();
    weather.update(44.88, -93.22, 100_000);
    settings.set(ids.mode, "manual");
    expect(sent[0]!.signal.aborted).toBe(true);
    fly(weather);
    expect(sent).toHaveLength(1);
    expect(weather.panelState).toEqual({ mode: "manual", consent: true, status: null, credits: [] });
  });

  it("gives Manual's chosen turbulence and wind a new revision", () => {
    const { settings, weather, changes } = setup();
    const first = weather.snapshot;
    settings.set(ids.manualTurbulence, "moderate");
    const second = weather.snapshot;
    expect(second.revision).toBeGreaterThan(first.revision);
    expect(second.turbulence.severity).toBe(4);
    weather.setManualWind({ windDirectionDeg: 270, windSpeedKts: 20 });
    expect(weather.snapshot).toBe(second);
    weather.setManualWind({ windDirectionDeg: 180, windSpeedKts: 10 });
    expect(weather.snapshot.revision).toBeGreaterThan(second.revision);
    expect(weather.snapshot.wind.north[0][0]).toBeCloseTo(10 * 1852 / 3600, 4);
    expect(changes()).toBe(2);
  });

  it("tells its subscribers of a change, never while it is being created, and stops when they leave", () => {
    const settings = createSettingsRegistry({ searchParams: new URLSearchParams() });
    settings.register(WEATHER_PARAMETERS);
    // Live without consent reports that it needs it while being configured.
    settings.set(ids.mode, "live");
    const weather = createFlightWeather({
      settings, manualWind: { windDirectionDeg: 0, windSpeedKts: 0 }, simTimeMs: () => NOW,
      sourceOptions: { fetch: () => new Promise(() => {}), nowMs: () => NOW, scheduleIdle: task => task() },
    });
    expect(weather.panelState.status).toMatchObject({ state: "needs-consent" });
    const listener = vi.fn();
    const leave = weather.subscribe(listener);
    settings.set(ids.mode, "manual");
    expect(listener).toHaveBeenCalledOnce();
    leave();
    weather.setManualWind({ windDirectionDeg: 90, windSpeedKts: 5 });
    expect(listener).toHaveBeenCalledOnce();
    weather.dispose();
  });

  it("asks for snow only once the pilot wants it drawn, and drops it when they no longer do", async () => {
    const settings = createSettingsRegistry({ searchParams: new URLSearchParams() });
    settings.register(WEATHER_PARAMETERS);
    const sent: string[] = [];
    const hour = Math.floor(NOW / 3_600_000) * 3600;
    const answer = (body: unknown) => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)) });
    const weather = createFlightWeather({
      settings, manualWind: { windDirectionDeg: 0, windSpeedKts: 0 }, simTimeMs: () => NOW,
      sourceOptions: {
        fetch: url => {
          sent.push(url);
          const points = new URL(url).searchParams.get("latitude")!.split(",").length;
          return new URL(url).searchParams.get("hourly")?.split(",").includes("snow_depth") && points > 1
            ? answer(Array.from({ length: points }, () => ({ elevation: 260, hourly: { time: [hour], snow_depth: [0.2] } })))
            : answer({ elevation: 260, hourly: { time: [hour], wind_speed_10m: [5], wind_direction_10m: [270] } });
        },
        nowMs: () => NOW,
        scheduleIdle: task => task(),
      },
    });
    const settle = async (nowMs: number) => {
      weather.update(44.88, -93.22, nowMs);
      // The answer, its text and its parse are each a step later.
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    settings.setMany({ [ids.mode]: "live", [ids.consent]: true });
    await settle(100_000);
    await settle(101_000);
    // The profile only: snow is off.
    expect(sent).toHaveLength(1);
    expect(weather.snapshot).toMatchObject({ mode: "live", snow: null });

    settings.set(ids.snow, true);
    expect(weather.settings.snow).toBe(true);
    await settle(102_000);
    expect(sent).toHaveLength(2);
    expect(new URL(sent[1]!).searchParams.get("latitude")!.split(",")).toHaveLength(25);
    const withSnow = weather.snapshot;
    expect(withSnow.snow?.depthCm[12]).toBe(20);

    settings.set(ids.snow, false);
    expect(weather.snapshot.snow).toBeNull();
    expect(weather.snapshot.revision).toBeGreaterThan(withSnow.revision);
    await settle(103_000);
    expect(sent).toHaveLength(2);
    weather.dispose();
  });

  it("draws snow only while chosen, in Live or A date, with sending allowed", () => {
    const { settings, weather } = setup();
    const setTerrainSnow = vi.fn();
    const leave = followSnow({ setTerrainSnow }, weather);
    expect(setTerrainSnow).toHaveBeenLastCalledWith(false, null);
    settings.set(ids.snow, true);
    // Manual has no snow, and no consent means no data.
    expect(setTerrainSnow).toHaveBeenLastCalledWith(false, null);
    settings.set(ids.mode, "live");
    expect(setTerrainSnow).toHaveBeenLastCalledWith(false, null);
    weather.allow();
    // On at once, so the shader is built with the setting and not when the data arrives.
    expect(setTerrainSnow).toHaveBeenLastCalledWith(true, null);
    settings.set(ids.snow, false);
    expect(setTerrainSnow).toHaveBeenLastCalledWith(false, null);
    leave();
    const calls = setTerrainSnow.mock.calls.length;
    settings.set(ids.snow, true);
    expect(setTerrainSnow).toHaveBeenCalledTimes(calls);
  });

  it("draws haze and fog only while chosen, in Live or A date, with sending allowed, and gives the sky only changes", () => {
    const listeners = new Set<() => void>();
    let settingsNow: WeatherSettingsValues = {
      mode: "manual", dateIso: "", consent: false, manualTurbulence: "off", turbulence: false, snow: false, fog: false,
    } as WeatherSettingsValues;
    let snapshot: WeatherSnapshot = manualWeatherSnapshot(1, { windDirectionDeg: 0, windSpeedKts: 0 });
    const weather = {
      get settings() { return settingsNow; },
      get snapshot() { return snapshot; },
      subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    } as unknown as FlightWeather;
    const change = (next: Partial<WeatherSettingsValues>, nextSnapshot = snapshot) => {
      settingsNow = { ...settingsNow, ...next };
      snapshot = nextSnapshot;
      for (const listener of listeners) listener();
    };
    const setFog = vi.fn();
    const follower = followFog({ setFog }, weather);
    // Off: the sky is told so once, and the frame does nothing.
    expect(setFog.mock.calls).toEqual([[null]]);
    expect(follower.on).toBe(false);
    follower.update(1500, 30);
    change({ fog: true });
    change({ mode: "live" });
    expect(setFog).toHaveBeenCalledTimes(1);

    // On with no data yet: clear air, so only the setting builds the shaders.
    change({ consent: true });
    expect(follower.on).toBe(true);
    expect(setFog).toHaveBeenLastCalledWith({ visibilityMeters: Infinity, scaleHeightMeters: 1000, groundMeters: 0 });
    follower.update(1500, 30);
    expect(setFog).toHaveBeenLastCalledWith({ visibilityMeters: Infinity, scaleHeightMeters: 1000, groundMeters: 30 });
    const calls = setFog.mock.calls.length;
    follower.update(800, 30);
    expect(setFog).toHaveBeenCalledTimes(calls);

    // Live data: 4 km haze under a 600 m boundary layer, ground at 260 m, overcast from 1000 to 1800 m.
    const live = {
      ...snapshot, mode: "live", groundMeters: 260, visibilityMeters: 4000, boundaryLayerMeters: 600,
      cloudLayers: [{ baseMeters: 1000, topMeters: 1800, cover: 0.9, windNorthMps: 0, windEastMps: 0 }],
    } as unknown as WeatherSnapshot;
    change({}, live);
    expect(setFog).toHaveBeenLastCalledWith({ visibilityMeters: 4000, scaleHeightMeters: 600, groundMeters: 290 });
    // Into the cloud: its base is above sea level, and the globe draws sea level 30 m up.
    // Below base (990 m MSL): clear-air haze unchanged.
    follower.update(1020, 30);
    expect(setFog).toHaveBeenCalledTimes(calls + 1);
    // Halfway through the 80 m entry ramp (1040 m MSL = base + 40 m): smoothly blended between 4000 m and 150 m.
    follower.update(1070, 30);
    const partial = setFog.mock.calls.at(-1)?.[0] as { visibilityMeters: number; scaleHeightMeters: number; groundMeters: number };
    expect(partial.visibilityMeters).toBeGreaterThan(IN_CLOUD_VISIBILITY_METERS);
    expect(partial.visibilityMeters).toBeLessThan(4000);
    expect(partial.scaleHeightMeters).toBeCloseTo(1200, 6);
    expect(partial.groundMeters).toBe(290);
    // Full cloud interior (1120 m MSL >= base + 80 m): 150 m fog, infinite scale height.
    follower.update(1150, 30);
    expect(setFog).toHaveBeenLastCalledWith({ visibilityMeters: IN_CLOUD_VISIBILITY_METERS, scaleHeightMeters: Infinity, groundMeters: 290 });
    const inInteriorCalls = setFog.mock.calls.length;
    follower.update(1500, 30);
    expect(setFog).toHaveBeenCalledTimes(inInteriorCalls);
    // Above top (1870 m MSL): back to clear-air haze.
    follower.update(1900, 30);
    expect(setFog).toHaveBeenLastCalledWith({ visibilityMeters: 4000, scaleHeightMeters: 600, groundMeters: 290 });

    // Off again: null, and nothing more from the frame.
    change({ fog: false });
    expect(setFog).toHaveBeenLastCalledWith(null);
    const offCalls = setFog.mock.calls.length;
    follower.update(1040, 30);
    expect(setFog).toHaveBeenCalledTimes(offCalls);

    // Leaving keeps the sky's fog: it belongs to the visit. A new follower takes up the setting.
    change({ fog: true });
    follower.dispose();
    const left = setFog.mock.calls.length;
    change({ mode: "manual" });
    expect(setFog).toHaveBeenCalledTimes(left);
    // On again from the last height and sea level the frame gave.
    expect(setFog).toHaveBeenLastCalledWith({ visibilityMeters: 4000, scaleHeightMeters: 600, groundMeters: 290 });
    followFog({ setFog }, weather).dispose();
    expect(setFog).toHaveBeenLastCalledWith(null);
  });

  it("draws clouds only while chosen, in Live or A date, with sending allowed, and offsets bases by sea level", () => {
    const listeners = new Set<() => void>();
    let settingsNow: WeatherSettingsValues = {
      mode: "manual", dateIso: "", consent: false, manualTurbulence: "off", turbulence: false,
      snow: false, fog: false, clouds: false, precipitation: false,
    };
    let snapshot: WeatherSnapshot = manualWeatherSnapshot(1, { windDirectionDeg: 0, windSpeedKts: 0 });
    const weather = {
      get settings() { return settingsNow; },
      get snapshot() { return snapshot; },
      get dataTimeMs() { return 0; },
      subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    } as unknown as FlightWeather;
    const change = (next: Partial<WeatherSettingsValues>, nextSnapshot = snapshot) => {
      settingsNow = { ...settingsNow, ...next };
      snapshot = nextSnapshot;
      for (const listener of listeners) listener();
    };
    const setClouds = vi.fn();
    const follower = followClouds({ setClouds }, weather);
    expect(follower.on).toBe(false);
    expect(setClouds).toHaveBeenLastCalledWith(null);
    follower.update(30, 5);
    expect(setClouds).toHaveBeenCalledTimes(1);

    const live = {
      ...snapshot, revision: 2, mode: "live",
      cloudLayers: [{ baseMeters: 1000, topMeters: 1800, cover: 0.8, windNorthMps: 4, windEastMps: 10 }],
    } as unknown as WeatherSnapshot;
    change({ clouds: true, mode: "live", consent: true }, live);
    expect(follower.on).toBe(true);
    follower.update(30, 12);
    const arg = setClouds.mock.calls.at(-1)?.[0];
    expect(arg.simTimeSec).toBe(12);
    expect(arg.layers).toHaveLength(1);
    expect(arg.layers[0]).toMatchObject({ baseMeters: 1030, topMeters: 1830, cover: 0.8, windNorthMps: 4, windEastMps: 10 });
    // Unchanged frame (paused): no redundant call.
    const count = setClouds.mock.calls.length;
    follower.update(30, 12);
    expect(setClouds).toHaveBeenCalledTimes(count);

    change({ clouds: false });
    expect(setClouds).toHaveBeenLastCalledWith(null);
    follower.dispose();
  });

  it("draws precipitation below cloud base, switches phase at the freezing level, and stops when off", () => {
    const listeners = new Set<() => void>();
    let settingsNow: WeatherSettingsValues = {
      mode: "manual", dateIso: "", consent: false, manualTurbulence: "off", turbulence: false,
      snow: false, fog: false, clouds: false, precipitation: false,
    };
    let snapshot: WeatherSnapshot = manualWeatherSnapshot(1, { windDirectionDeg: 0, windSpeedKts: 0 });
    const weather = {
      get settings() { return settingsNow; },
      get snapshot() { return snapshot; },
      get dataTimeMs() { return 0; },
      subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    } as unknown as FlightWeather;
    const change = (next: Partial<WeatherSettingsValues>, nextSnapshot = snapshot) => {
      settingsNow = { ...settingsNow, ...next };
      snapshot = nextSnapshot;
      for (const listener of listeners) listener();
    };
    const setPrecipitation = vi.fn();
    const follower = followPrecipitation({ setPrecipitation }, weather);
    expect(follower.on).toBe(false);
    expect(setPrecipitation).toHaveBeenLastCalledWith(null);

    const live = {
      ...snapshot, revision: 2, mode: "live",
      cloudLayers: [{ baseMeters: 2000, topMeters: 3200, cover: 0.9, windNorthMps: 0, windEastMps: 0 }],
      precipitation: { mmPerHour: 6, phase: "rain", freezingLevelMeters: 1200 },
    } as unknown as WeatherSnapshot;
    change({ precipitation: true, mode: "live", consent: true }, live);
    expect(follower.on).toBe(true);

    // Below freezing level (800 m MSL, seaLevel 30 => globe alt 830 m): rain.
    follower.update(830, 30, 50, 0, 0, 10);
    expect(setPrecipitation.mock.calls.at(-1)?.[0]).toMatchObject({ phase: "rain", mmPerHour: 6, velocityNorthMps: 50, simTimeSec: 10 });

    // Above freezing level, below cloud base (1500 m MSL => globe alt 1530 m): snow!
    follower.update(1530, 30, 50, 0, 0, 11);
    expect(setPrecipitation.mock.calls.at(-1)?.[0]).toMatchObject({ phase: "snow", mmPerHour: 6, simTimeSec: 11 });

    // Above lowest cloud base (2200 m MSL => globe alt 2230 m): none (null).
    follower.update(2230, 30, 50, 0, 0, 12);
    expect(setPrecipitation).toHaveBeenLastCalledWith(null);

    change({ precipitation: false });
    expect(setPrecipitation).toHaveBeenLastCalledWith(null);
    follower.dispose();
  });

  it("samples A date's data at the chosen day and the sky's time of day, and Live's at the page clock", () => {
    const { settings, weather } = setup();
    expect(weather.dataTimeMs).toBe(0);
    settings.set(ids.mode, "date");
    settings.set(ids.date, "1995-01-15");
    expect(weather.dataTimeMs).toBe(Date.UTC(1995, 0, 15, 21, 10));
    settings.set(ids.mode, "live");
    expect(weather.dataTimeMs).toBe(NOW);
    settings.set(ids.mode, "manual");
    expect(weather.dataTimeMs).toBe(0);
  });
});
