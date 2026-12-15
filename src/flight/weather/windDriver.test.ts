import { manualWeatherSnapshot, MANUAL_TURBULENCE, sampleWind, type WeatherSnapshot } from "@foss-earth/weather";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWindDriver, WIND_PROPERTIES } from "./windDriver";

vi.mock("@foss-earth/weather", async importOriginal => {
  const actual = await importOriginal<typeof import("@foss-earth/weather")>();
  return { ...actual, sampleWind: vi.fn(actual.sampleWind) };
});

const FPS = 1 / 0.3048;
const HOUR_MS = 3_600_000;
const T0 = Date.UTC(2026, 11, 6, 21);
const CALM = { windDirectionDeg: 0, windSpeedKts: 0 };

afterEach(() => { vi.mocked(sampleWind).mockClear(); });

/** Live-like data: calm at 10 m, 5 m/s north at 500 m, 15 at 1,500 m, 20 at 3,000 m, 2 m/s more an hour later. */
function liveSnapshot(revision: number, turbulence = MANUAL_TURBULENCE.off): WeatherSnapshot {
  const at = (extra: number) => new Float32Array([0, 5, 15, 20].map(value => value + extra));
  return {
    ...manualWeatherSnapshot(revision, CALM),
    mode: "live",
    cell: { latDeg: 45, lonDeg: -93.25 },
    wind: {
      heightsMeters: new Float32Array([10, 500, 1500, 3000]),
      north: [at(0), at(2)],
      east: [new Float32Array(4), new Float32Array(4)],
      hoursMs: [T0, T0 + HOUR_MS],
      roughnessMeters: 0.03,
    },
    turbulence,
  };
}

function setup(snapshot: WeatherSnapshot) {
  const writes: { name: string; value: number; atMs: number }[] = [];
  let now = 0;
  const weather = { snapshot, dataTimeMs: T0 };
  const hold = { value: false };
  const holdTurbulence = vi.fn(() => hold.value);
  const driver = createWindDriver({
    sdk: { setPropertyValue: (name, value) => { writes.push({ name, value, atMs: now }); } },
    weather,
    holdTurbulence,
  });
  /** Frames at 60 Hz for `seconds`, at the height `heightAt(t)` after `t` seconds, with the data clock running. */
  const fly = (seconds: number, heightAt: (t: number) => number): void => {
    const start = now;
    for (let frame = 0; frame < seconds * 60; frame++) {
      now = start + (frame * 1000) / 60;
      weather.dataTimeMs = T0 + now;
      driver.update(heightAt((now - start) / 1000), now);
    }
    now = start + seconds * 1000;
  };
  const named = (name: string) => writes.filter(write => write.name === name);
  return { driver, weather, writes, hold, holdTurbulence, fly, named };
}

const turbulenceNames: string[] = [WIND_PROPERTIES.turbulenceType, WIND_PROPERTIES.windAt20ft, WIND_PROPERTIES.severity, WIND_PROPERTIES.randomSeed];

describe("the wind driver", () => {
  it("writes nothing in Manual's default calm, smooth air, even across resets", () => {
    const { driver, writes, holdTurbulence, fly } = setup(manualWeatherSnapshot(1, CALM));
    fly(30, t => 300 + 50 * t);
    driver.reapply();
    fly(1, () => 2000);
    expect(writes).toEqual([]);
    // Nothing to hold, so nothing is asked.
    expect(holdTurbulence).not.toHaveBeenCalled();
    // A wind the same everywhere is sampled once, not five times a second.
    expect(sampleWind).toHaveBeenCalledTimes(2);
  });

  it("writes a Manual wind once, as the pilot set it, and again when it changes", () => {
    const { driver, weather, writes, fly } = setup(manualWeatherSnapshot(1, { windDirectionDeg: 180, windSpeedKts: 10 }));
    fly(10, t => 500 + 20 * t);
    // From the south: the air moves north.
    expect(writes).toEqual([{ name: WIND_PROPERTIES.north, value: expect.closeTo(10 * 1852 / 3600 * FPS, 6), atMs: 0 }]);
    // A change below the write step is still the pilot's: a new snapshot is written exactly.
    weather.snapshot = manualWeatherSnapshot(2, { windDirectionDeg: 180, windSpeedKts: 10.1 });
    fly(1, () => 700);
    expect(writes.at(-1)).toMatchObject({ name: WIND_PROPERTIES.north, value: expect.closeTo(10.1 * 1852 / 3600 * FPS, 6) });
    expect(writes).toHaveLength(2);
    expect(driver.wind.north).toBeCloseTo(10.1 * 1852 / 3600, 6);
  });

  it("samples at most five times a second and writes under ten properties a second on a cruise track", () => {
    const { writes, fly } = setup(liveSnapshot(1));
    // A climb through the shear at 10 m/s, then a minute's cruise with an altitude hold's wander.
    fly(150, t => 300 + 10 * t);
    fly(60, t => 1800 + 3 * Math.sin(t));
    const seconds = new Map<number, number>();
    for (const write of writes) seconds.set(Math.floor(write.atMs / 1000), (seconds.get(Math.floor(write.atMs / 1000)) ?? 0) + 1);
    expect(Math.max(...seconds.values())).toBeLessThan(10);
    // Wind changes only with height and time here: a write every 0.1 m/s of it, and none for the wander.
    expect(writes.length).toBeGreaterThan(50);
    expect(writes.filter(write => write.atMs >= 150_000)).toHaveLength(0);
    expect(vi.mocked(sampleWind).mock.calls.length).toBeLessThanOrEqual(210 * 5 + 1);
  });

  it("samples at once after a climb or descent of more than 15 m", () => {
    const { driver } = setup(liveSnapshot(1));
    driver.update(1000, 0);
    driver.update(1015, 10);
    expect(sampleWind).toHaveBeenCalledTimes(1);
    driver.update(984, 20);
    expect(sampleWind).toHaveBeenCalledTimes(2);
  });

  it("writes turbulence only when the snapshot's revision changes", () => {
    const { weather, named, writes, fly } = setup(liveSnapshot(1, MANUAL_TURBULENCE.moderate));
    fly(5, () => 1000);
    const first = writes.filter(write => turbulenceNames.includes(write.name));
    expect(first.map(write => [write.name, write.value])).toEqual([
      [WIND_PROPERTIES.turbulenceType, 4],
      [WIND_PROPERTIES.windAt20ft, expect.closeTo(30 * 1852 / 3600 * FPS, 4)],
      [WIND_PROPERTIES.severity, 4],
      [WIND_PROPERTIES.randomSeed, 1],
    ]);
    fly(30, t => 1000 + 30 * t);
    expect(writes.filter(write => turbulenceNames.includes(write.name))).toHaveLength(4);
    // The same turbulence in new data: only its gusts are new.
    weather.snapshot = liveSnapshot(2, MANUAL_TURBULENCE.moderate);
    fly(1, () => 1900);
    expect(writes.filter(write => turbulenceNames.includes(write.name)).slice(4).map(write => [write.name, write.value]))
      .toEqual([[WIND_PROPERTIES.randomSeed, 2]]);
    // Smooth air again: severity zero turns JSBSim's model off.
    weather.snapshot = liveSnapshot(3);
    fly(1, () => 1900);
    expect(named(WIND_PROPERTIES.severity).at(-1)!.value).toBe(0);
    expect(named(WIND_PROPERTIES.randomSeed)).toHaveLength(2);
  });

  it("holds turbulence at zero while told to, and restores it afterwards", () => {
    const { hold, named, fly } = setup(manualWeatherSnapshot(1, CALM, "severe"));
    hold.value = true;
    fly(2, () => 100);
    expect(named(WIND_PROPERTIES.severity)).toEqual([]);
    hold.value = false;
    fly(2, () => 100);
    expect(named(WIND_PROPERTIES.severity).map(write => write.value)).toEqual([6]);
    hold.value = true;
    fly(2, () => 100);
    expect(named(WIND_PROPERTIES.severity).map(write => write.value)).toEqual([6, 0]);
    hold.value = false;
    fly(2, () => 100);
    // The same gusts as before the hold.
    expect(named(WIND_PROPERTIES.severity).map(write => write.value)).toEqual([6, 0, 6]);
    expect(named(WIND_PROPERTIES.randomSeed).map(write => write.value)).toEqual([1, 1]);
  });

  it("writes the wind again after a reset once it has written one", () => {
    const { driver, writes, fly } = setup(manualWeatherSnapshot(1, { windDirectionDeg: 45, windSpeedKts: 15 }));
    fly(1, () => 500);
    expect(writes).toHaveLength(2);
    fly(5, () => 500);
    expect(writes).toHaveLength(2);
    driver.reapply();
    fly(1, () => 500);
    expect(writes.slice(2).map(write => write.name)).toEqual([WIND_PROPERTIES.north, WIND_PROPERTIES.east]);
    expect(writes.at(-1)!.value).toBeCloseTo(-15 * 1852 / 3600 * Math.SQRT1_2 * FPS, 4);
  });

  it("lets turbulence alone leave a resting aircraft be, and wakes it for a 1 m/s change in the mean wind", () => {
    const { driver, weather, fly } = setup(manualWeatherSnapshot(1, { windDirectionDeg: 0, windSpeedKts: 10 }));
    fly(1, () => 300);
    driver.noteRest();
    weather.snapshot = manualWeatherSnapshot(2, { windDirectionDeg: 0, windSpeedKts: 10 }, "severe");
    fly(1, () => 300);
    expect(driver.windMovedSinceRest()).toBe(false);
    // 1.9 kt is under 1 m/s.
    weather.snapshot = manualWeatherSnapshot(3, { windDirectionDeg: 0, windSpeedKts: 11.9 }, "severe");
    fly(1, () => 300);
    expect(driver.windMovedSinceRest()).toBe(false);
    weather.snapshot = manualWeatherSnapshot(4, { windDirectionDeg: 0, windSpeedKts: 12 }, "severe");
    fly(1, () => 300);
    expect(driver.windMovedSinceRest()).toBe(true);
  });
});
