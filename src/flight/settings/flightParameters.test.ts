// @vitest-environment jsdom
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSettingsRegistry, getAppSettings, resetAppSettings, SETTINGS_STORAGE_KEY, validateValue } from "foss-earth/settings";
import { registerAircraftMod, unregisterAircraftMod, type AircraftDefinition, type AircraftFamilyDefinition } from "@0sfs/aircraft/aircraftCatalog";
import { aircraftSelectionValues, readAircraftSelection } from "@0sfs/aircraft/aircraftSelectionSetting";
import type { AircraftId } from "@0sfs/aircraft/aircraftIds";
import { FLIGHT_SECTION_TITLES, flightParameterDefaults, flightParameterStore, OSFS_PARAMETERS } from "./flightParameters";
import { FLIGHT_PRESETS } from "./flightPresets";
import { DEFAULT_PHYSICS_HZ, PHYSICS_RATE_PARAMETER_ID, readPhysicsHz } from "../physics/physicsRate";
import { parameterSourceFile, registerFlightSettings } from "./registerFlightSettings";
import { readControlSharing } from "@0sfs/rc/controlSharing";

afterEach(() => { vi.unstubAllGlobals(); resetAppSettings(); });

/** Sections 0sfs adds parameters to that FOSS Earth owns and titles. */
const FOSS_EARTH_SECTIONS = new Set(["basemap/detail", "controls/orbit"]);

describe("flight parameter catalogue", () => {
  it("lets live Debug controls override a force URL and reset to aircraft host defaults", () => {
    const settings = createSettingsRegistry({ storage: null, searchParams: new URLSearchParams(
      "forces=1&force-labels=0&force-arrow-scale=0.6&force-label-scale=0.25&force-scale=10&force-max-arrow=0.45&force-moment-scale=0.0002",
    ) });
    settings.register(OSFS_PARAMETERS);
    settings.setHostDefault("osfs.forces.newtonsPerMeter", 36, "aircraft force profile");
    expect(settings.get("osfs.forces.enabled")).toBe(true);
    expect(settings.get("osfs.forces.labels")).toBe(false);
    expect(settings.get("osfs.forces.labelScale")).toBe(0.25);
    expect(settings.get("osfs.forces.arrowScale")).toBe(0.6);
    expect(settings.get("osfs.forces.newtonsPerMeter")).toBe(10);
    expect(settings.get("osfs.forces.maxArrowMeters")).toBe(0.45);
    expect(settings.get("osfs.forces.newtonMetersPerDegree")).toBe(0.0002);
    expect(settings.set("osfs.forces.labelScale", 0.5).ok).toBe(true);
    expect(settings.get("osfs.forces.labelScale")).toBe(0.5);
    expect(settings.set("osfs.forces.labelScale", 9).ok).toBe(false);
    settings.reset("osfs.forces.newtonsPerMeter");
    expect(settings.get("osfs.forces.newtonsPerMeter")).toBe(36);
  });

  it("applies a velocity profile without overwriting the pilot’s orbit or response choices", () => {
    const settings = createSettingsRegistry({ storage: null });
    settings.register(OSFS_PARAMETERS);
    for (const [key, value, choice] of [
      ["osfs.camera.chaseFrame", "planet", "momentum"],
      ["osfs.input.keyboard.mode", "direct", "rate"],
    ] as const) {
      const initial = settings.get(key);
      settings.setHostDefault(key, value, "velocity profile");
      expect(settings.get(key)).toBe(value);
      expect(settings.set(key, choice).ok).toBe(true);
      settings.setHostDefault(key, initial, "standard profile");
      expect(settings.get(key)).toBe(choice);
      settings.reset(key);
      expect(settings.get(key)).toBe(initial);
    }
  });

  it("keeps explicit camera choices over a quadcopter's Yaw default, including after reload", () => {
    const saved = new Map<string, string>();
    const storage = {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value); },
      removeItem: (key: string) => { saved.delete(key); },
    };
    let settings = createSettingsRegistry({ storage });
    settings.register(OSFS_PARAMETERS);
    expect(settings.get("osfs.camera.chaseFrame")).toBe("aircraft");
    expect(settings.get("osfs.camera.yawSpringTime")).toBe(.12);
    settings.setHostDefault("osfs.camera.chaseFrame", "yaw", "quadcopter camera");
    expect(settings.get("osfs.camera.chaseFrame")).toBe("yaw");
    settings.set("osfs.camera.chaseFrame", "momentum");
    settings = createSettingsRegistry({ storage });
    settings.register(OSFS_PARAMETERS);
    settings.setHostDefault("osfs.camera.chaseFrame", "yaw", "quadcopter camera");
    expect(settings.get("osfs.camera.chaseFrame")).toBe("momentum");
    settings.reset("osfs.camera.chaseFrame");
    expect(settings.get("osfs.camera.chaseFrame")).toBe("yaw");
    settings.setHostDefault("osfs.camera.chaseFrame", "aircraft", "fixed wing camera");
    expect(settings.get("osfs.camera.chaseFrame")).toBe("aircraft");
    expect(settings.set("osfs.camera.yawSpringTime", 0)).toEqual({ ok: true });
    expect(settings.set("osfs.camera.yawSpringTime", 1.1).ok).toBe(false);
  });

  it("ignores saved exclusive takeover policies and retains only shared input priority", () => {
    const saved = new Map([[SETTINGS_STORAGE_KEY, JSON.stringify({ version: 1, values: {
      "osfs.remote.sharing": "exclusive", "osfs.remote.handover": "auto",
      "osfs.remote.returnIdle": 1, "osfs.remote.holdLast": 0,
      "osfs.remote.blendPriority": "computer",
    } })]]);
    const settings = createSettingsRegistry({ storage: {
      getItem: key => saved.get(key) ?? null,
      setItem: (key, value) => { saved.set(key, value); },
      removeItem: key => { saved.delete(key); },
    } });
    settings.register(OSFS_PARAMETERS);
    const parameters = flightParameterStore(settings);
    expect(readControlSharing(parameters)).toEqual({
      mode: "blend", handover: "phone", returnIdleMs: 0, holdMs: 5000, priority: "computer",
    });
    for (const id of ["osfs.remote.sharing", "osfs.remote.handover", "osfs.remote.returnIdle", "osfs.remote.holdLast"]) {
      expect(settings.has(id)).toBe(false);
    }
    expect(settings.list({ tab: "remote", section: "control" }).map(spec => spec.id)).toEqual(["osfs.remote.blendPriority", "osfs.remote.hostFlightUi"]);
  });

  it("requires holding the brake slider by default and saves persistence in Controls", () => {
    const registry = createSettingsRegistry({ storage: null });
    registry.register(OSFS_PARAMETERS);
    expect(registry.get("osfs.input.keepSliderBrakes")).toBe(false);
    expect(registry.inspect("osfs.input.keepSliderBrakes").spec.home).toEqual({
      tab: "controls", section: "braking", level: "main",
    });
    expect(registry.set("osfs.input.keepSliderBrakes", true)).toEqual({ ok: true });
    expect(registry.get("osfs.input.keepSliderBrakes")).toBe(true);
  });
  it("restores the complete aircraft choice after the page's settings are recreated", () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value); },
      removeItem: (key: string) => { saved.delete(key); },
    });
    const choice = { aircraftId: "cirrus-vision-jet-g2", generationId: "g2+", lodId: "hd" } as const;
    const parameters = registerFlightSettings(getAppSettings());
    expect(parameters.setMany(aircraftSelectionValues(choice))).toEqual({ ok: true });

    resetAppSettings();
    // Diagnostics initialize Earth's registry before the flight registers its
    // catalogue. Neither that step nor a storage refresh may delete osfs.*.
    const rebooted = getAppSettings();
    rebooted.reload();
    const restored = registerFlightSettings(rebooted);
    expect(readAircraftSelection(restored)).toEqual(choice);
    expect(JSON.parse(saved.get(SETTINGS_STORAGE_KEY)!).values).toMatchObject(aircraftSelectionValues(choice));
  });

  it("accepts an aircraft a mod added after the settings catalogue was built", () => {
    const parameters = registerFlightSettings(getAppSettings());
    const credit = { artist: "0SFS", note: "test" };
    const family = {
      id: "dji-mini2", label: "DJI Mini 2", summary: "test",
      thumbnail: { path: "", credit }, defaultAircraftId: "dji-mini2",
      variants: [{ id: "dji-mini2", aircraftId: "dji-mini2", label: "DJI Mini 2" }],
    } as unknown as AircraftFamilyDefinition;
    const definition = {
      id: "dji-mini2", familyId: "dji-mini2", label: "DJI Mini 2", summary: "test",
      modelYawRad: 0, modelOffset: { x: 0, y: 0, z: 0 }, propellerBlades: 0,
      lods: [{ id: "lod0", label: "Procedural", triangles: 12, path: "", autoFromMeters: 0, credit }],
    } as unknown as AircraftDefinition;
    try {
      registerAircraftMod(family, [definition]);
      const choice = { aircraftId: "dji-mini2" as AircraftId, generationId: "dji-mini2", lodId: "auto" } as const;
      expect(parameters.setMany(aircraftSelectionValues(choice))).toEqual({ ok: true });
      expect(readAircraftSelection(parameters).aircraftId).toBe("dji-mini2");
    } finally {
      unregisterAircraftMod("dji-mini2", ["dji-mini2"]);
    }
  });

  it("keeps the engine spool diagram on the Engine tab until the flight view asks for it", () => {
    const settings = createSettingsRegistry({ storage: null });
    settings.register(OSFS_PARAMETERS);
    expect(settings.get("osfs.engineMonitor.showOn")).toBe("engine-tab");
    expect(settings.inspect("osfs.engineMonitor.showOn").spec.home).toMatchObject({ tab: "engine", section: "engine" });
    expect(settings.set("osfs.engineMonitor.showOn", "fly-ui")).toEqual({ ok: true });
    expect(settings.set("osfs.engineMonitor.showOn", "hud").ok).toBe(false);
  });

  it("exposes bounded history metric and storage budgets independently of hidden capture", () => {
    const settings = createSettingsRegistry({ storage: null });
    settings.register(OSFS_PARAMETERS);
    expect(settings.get("osfs.engineMonitor.historyMetrics")).toBe(32);
    expect(settings.inspect("osfs.engineMonitor.historyMetrics").bounds).toMatchObject({ min: 1, max: 256 });
    expect(settings.get("osfs.engineMonitor.historyMemoryKiB")).toBe(4096);
    expect(settings.inspect("osfs.engineMonitor.historyMemoryKiB").bounds).toMatchObject({ min: 64, max: 65536 });
    expect(settings.get("osfs.engineMonitor.hiddenHistory")).toBe(true);
    for (const id of ["osfs.engineMonitor.historyMetrics", "osfs.engineMonitor.historyMemoryKiB", "osfs.engineMonitor.hiddenHistory"]) {
      expect(settings.inspect(id).spec.home).toMatchObject({ tab: "engine", section: "history" });
    }
    expect(settings.set("osfs.engineMonitor.historyMetrics", 257).ok).toBe(false);
    expect(settings.set("osfs.engineMonitor.historyMemoryKiB", 63).ok).toBe(false);
  });

  it("bounds sound sources by their actual counts without unused grain controls", () => {
    const settings = createSettingsRegistry({ storage: null });
    settings.register(OSFS_PARAMETERS);
    for (const [tier, maximum] of [["low", 5], ["med", 6], ["high", 8]] as const) {
      const id = `osfs.sound.${tier}.noiseBands`;
      expect(settings.get(id)).toBe(maximum);
      expect(settings.inspect(id).bounds).toMatchObject({ min: 0, max: maximum });
      expect(settings.set(id, maximum + 1).ok).toBe(false);
    }
    expect(OSFS_PARAMETERS.some(spec => /\.sound\.high\.(grains|grainStarts)$/.test(spec.id))).toBe(false);
  });

  it("registers in a FOSS Earth registry with every default valid, and the same defaults in memory", () => {
    const registry = createSettingsRegistry({ storage: null });
    registry.register(OSFS_PARAMETERS);
    const defaults = flightParameterDefaults();
    for (const spec of OSFS_PARAMETERS) {
      const state = registry.inspect(spec.id);
      expect(validateValue(state.spec, state.value, state.bounds, state.choices), spec.id).toBeNull();
      expect(registry.get(spec.id), spec.id).toEqual(defaults.get(spec.id));
    }
  });

  it("names each parameter under osfs., with a unit, a reason, a titled home and a source that exists", () => {
    const titled = new Set(FLIGHT_SECTION_TITLES.map(([tab, section]) => `${tab}/${section}`));
    for (const spec of OSFS_PARAMETERS) {
      expect(spec.id, spec.id).toMatch(/^osfs\.[a-zA-Z]+\.[a-zA-Z.]+$/);
      expect(spec.description.length, spec.id).toBeGreaterThan(10);
      expect(spec.defaultReason.length, spec.id).toBeGreaterThan(5);
      const home = `${spec.home.tab}/${spec.home.section}`;
      expect(titled.has(home) || FOSS_EARTH_SECTIONS.has(home), `${spec.id} in ${home}`).toBe(true);
      // Fly-owned sources stay app-relative. A moved source names its repo from
      // the organization folder, one level above this app.
      expect(existsSync(spec.source) || existsSync(join("..", spec.source)), `${spec.id}: ${spec.source}`).toBe(true);
      if (spec.kind === "number" || spec.kind === "range") expect("bounds" in spec, spec.id).toBe(true);
    }
    expect(new Set(OSFS_PARAMETERS.map(spec => spec.id)).size).toBe(OSFS_PARAMETERS.length);
  });

  it("links each parameter to its source in the 0SFS repository that has it", () => {
    const settings = getAppSettings();
    registerFlightSettings(settings);
    for (const spec of OSFS_PARAMETERS) {
      const { repository, path } = parameterSourceFile(spec.source);
      expect(settings.sourceUrl(spec.id), spec.id).toBe(`https://github.com/0SFS/${repository}/blob/main/${path}`);
      expect(existsSync(join("..", repository, path)), `${spec.id}: ${repository}/${path}`).toBe(true);
    }
    expect(settings.sourceUrl("osfs.start.airspeed")).toBe("https://github.com/0SFS/fly/blob/main/src/flight/jsbsim/bootstrapC172.ts");
    expect(settings.sourceUrl("osfs.assist.autoTrim")).toBe("https://github.com/0SFS/controls/blob/main/src/autoTrim.ts");
  });

  it("moves every old key's saved value into the registry once, and leaves the old keys for rollback", () => {
    const old: Record<string, string> = {
      "osfs.flight-terrain-requirement": "8192",
      "osfs.terrain-detail-anchor": "camera",
      "osfs.attitude-renderer": "canvas2d",
      "osfs.arcade-ground-launches": "on",
      "osfs.auto-trim": "off",
      "osfs.auto-roll-trim": "off",
      "osfs.gamepad-polling-rate": "60",
      "osfs.gamepad-response": JSON.stringify({ mode: "direct", responseTimeSec: 0.5, deadzoneMode: "scaled" }),
      "osfs.keyboard-stick": JSON.stringify({ mode: "rate", expo: 0.25, rateTimeToFull: 1.2 }),
      "osfs.autopilot.v1": JSON.stringify({ version: 1, backend: "ardupilot", axes: { gear: false }, throttleMode: "hold" }),
      "osfs.phone-camera-tuning": JSON.stringify({ send: "batch", present: "playout", bufferMs: 16, catchUp: 0, chaseFrame: "heading" }),
      "osfs.audio.settings.v1": JSON.stringify({ version: 1, requested: "low", masterVolume: 0.4 }),
      "osfs.engineMonitor.v1": JSON.stringify({ open: { all: true }, flowUnit: "gal/h" }),
      "osfs.ground-interaction.v1": JSON.stringify({ version: 1, rotation: "inertia", tireAudio: "slip", locked: { haptics: true } }),
      "osfs.aircraft": "cirrus-vision-jet-g2",
      "flight-sim.aircraft": "cessna-172",
      "osfs.aircraft-generation": "g2+",
      "osfs.aircraft-lod": "hd",
    };
    const storage = new Map(Object.entries(old));
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    });
    const settings = getAppSettings();
    registerFlightSettings(settings);
    expect(Object.fromEntries([
      "osfs.flight.minimum", "map.focus.refineFrom", "osfs.renderer.attitudeIndicator", "osfs.ground.arcadeLaunches",
      "osfs.assist.autoTrim", "osfs.assist.autoRollTrim", "osfs.input.gamepadPollingRate", "osfs.input.gamepadResponse",
      "osfs.input.gamepadResponseTime", "osfs.input.gamepadDeadzoneMode", "osfs.input.keyboard.mode",
      "osfs.input.keyboard.expo", "osfs.input.keyboard.rateTimeToFull", "osfs.autopilot.backend",
      "osfs.autopilot.axes.gear", "osfs.autopilot.throttleMode", "osfs.camera.phone.send", "osfs.camera.phone.bufferMs",
      "osfs.camera.phone.catchUp", "osfs.camera.chaseFrame", "osfs.sound.quality", "osfs.sound.masterVolume",
      "osfs.engineMonitor.fuelFlowUnit", "osfs.ground.rotation", "osfs.ground.tireAudio", "osfs.ground.lock.haptics",
      "osfs.aircraft.id", "osfs.aircraft.generation", "osfs.aircraft.lod",
    ].map(id => [id, settings.get(id)]))).toEqual({
      "osfs.flight.minimum": 8192, "map.focus.refineFrom": "camera", "osfs.renderer.attitudeIndicator": "canvas2d",
      "osfs.ground.arcadeLaunches": true, "osfs.assist.autoTrim": false, "osfs.assist.autoRollTrim": false,
      "osfs.input.gamepadPollingRate": 60, "osfs.input.gamepadResponse": "direct", "osfs.input.gamepadResponseTime": 0.5,
      "osfs.input.gamepadDeadzoneMode": "scaled", "osfs.input.keyboard.mode": "rate", "osfs.input.keyboard.expo": 0.25,
      "osfs.input.keyboard.rateTimeToFull": 1.2, "osfs.autopilot.backend": "ardupilot", "osfs.autopilot.axes.gear": false,
      "osfs.autopilot.throttleMode": "hold", "osfs.camera.phone.send": "batch", "osfs.camera.phone.bufferMs": 16,
      "osfs.camera.phone.catchUp": "jump", "osfs.camera.chaseFrame": "momentum", "osfs.sound.quality": "low",
      "osfs.sound.masterVolume": 0.4, "osfs.engineMonitor.fuelFlowUnit": "gal/h", "osfs.ground.rotation": "inertia",
      "osfs.ground.tireAudio": "slip", "osfs.ground.lock.haptics": true,
      // The newer key wins over the older one.
      "osfs.aircraft.id": "cirrus-vision-jet-g2", "osfs.aircraft.generation": "g2+", "osfs.aircraft.lod": "hd",
    });
    for (const [key, value] of Object.entries(old)) expect(storage.get(key), key).toBe(value);

    // A second start migrates nothing again, so an edit made since is kept.
    settings.set("osfs.flight.minimum", 1024);
    resetAppSettings();
    const again = getAppSettings();
    registerFlightSettings(again);
    expect(again.get("osfs.flight.minimum")).toBe(1024);
  });

  it("has presets whose every value the app takes, named and described, the defaults among them", () => {
    const settings = getAppSettings();
    registerFlightSettings(settings);
    expect(new Set(FLIGHT_PRESETS.map(preset => preset.id)).size).toBe(FLIGHT_PRESETS.length);
    for (const preset of FLIGHT_PRESETS) {
      expect(preset.id, preset.id).toMatch(/^osfs-[a-z-]+$/);
      expect(preset.description.length, preset.id).toBeGreaterThan(20);
      expect(settings.diffPreset(preset).rejected, preset.id).toEqual([]);
      expect(settings.listPresets().some(listed => listed.id === preset.id), preset.id).toBe(true);
    }
    // Wheel inertia is on by default; Minimal remains an explicit opt-out.
    expect(settings.get("osfs.ground.rotation")).toBe("inertia");
    expect(settings.matchingPreset({ tab: "aircraft", section: "ground" })).toBeNull();
    expect(settings.matchingPreset({ tab: "remote", section: "camera", prefix: "osfs.camera.phone." })?.id).toBe("osfs-phone-camera-recommended");
  });

  it("persists live afterburner and viewpoint controls at their single homes with fraction bounds", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    });
    const settings = getAppSettings();
    registerFlightSettings(settings);
    expect(settings.inspect("osfs.sound.engineVolume").bounds).toMatchObject({ min: 0, max: 8 });
    expect(settings.get("osfs.sound.masterVolume")).toBe(2);
    expect(settings.inspect("osfs.sound.masterVolume").bounds).toMatchObject({ min: 0, max: 8 });
    settings.set("osfs.sound.masterVolume", 6);
    settings.set("osfs.sound.engineVolume", 4);
    for (const [id, value] of [["osfs.sound.afterburnerVolume", 0.2], ["osfs.sound.listenerCockpitBlend", 0.65]] as const) {
      const inspected = settings.inspect(id);
      expect(inspected.spec.home).toMatchObject(id === "osfs.sound.afterburnerVolume"
        ? { tab: "exhaust", section: "afterburner" } : { tab: "sound", section: "sound" });
      expect(inspected.spec).toMatchObject({ unit: "fraction", kind: "number", appliesLive: true });
      expect(inspected.bounds).toMatchObject({ min: 0, max: 1 });
      expect(validateValue(inspected.spec, -0.01, inspected.bounds, inspected.choices)).not.toBeNull();
      expect(validateValue(inspected.spec, 1.01, inspected.bounds, inspected.choices)).not.toBeNull();
      settings.set(id, value);
    }
    resetAppSettings();
    const reloaded = getAppSettings();
    registerFlightSettings(reloaded);
    expect(reloaded.get("osfs.sound.masterVolume")).toBe(6);
    expect(reloaded.get("osfs.sound.engineVolume")).toBe(4);
    expect(reloaded.get("osfs.sound.afterburnerVolume")).toBe(0.2);
    expect(reloaded.get("osfs.sound.listenerCockpitBlend")).toBe(0.65);
  });

  it("preserves the dry physical-model display by default and saves the bounded dry-only adjustment", () => {
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value); } };
    const settings = createSettingsRegistry({ storage });
    settings.register(OSFS_PARAMETERS);
    const id = "osfs.exhaust.dryIntensity";
    expect(settings.get(id)).toBe(1);
    expect(settings.inspect(id).spec.home).toMatchObject({ tab: "exhaust", section: "gas" });
    expect(settings.set(id, 0.49).ok).toBe(false);
    expect(settings.set(id, 10.01).ok).toBe(false);
    expect(settings.set(id, 0.5).ok).toBe(true);
    expect(settings.set(id, 10).ok).toBe(true);
    const reloaded = createSettingsRegistry({ storage });
    reloaded.register(OSFS_PARAMETERS);
    expect(reloaded.get(id)).toBe(10);
  });

  it("steps physics at 60 Hz unless 30 or 120 Hz was saved, and never upgrades to 120 Hz on its own", () => {
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value); } };
    const boot = () => {
      const registry = createSettingsRegistry({ storage });
      registry.register(OSFS_PARAMETERS);
      return registry;
    };
    const settings = boot();
    const id = PHYSICS_RATE_PARAMETER_ID;
    // "Physics [30 / 60 / 120 Hz] ?" in Aircraft → Start, for the next flight.
    expect(settings.inspect(id).spec).toMatchObject({ label: "Physics", unit: "Hz", kind: "choice", default: "60",
      home: { tab: "aircraft", section: "start" }, appliesLive: false, persistDefault: true });
    expect(settings.inspect(id).spec.auto).toBeUndefined();
    expect(settings.inspect(id).choices.map(choice => [choice.id, choice.shortLabel, choice.label]))
      .toEqual([["30", "30", "30 Hz"], ["60", "60", "60 Hz"], ["120", "120 Hz", "120 Hz"]]);
    expect(settings.get(id)).toBe("60");
    expect(readPhysicsHz(settings)).toBe(DEFAULT_PHYSICS_HZ);
    expect(settings.set(id, "90").ok).toBe(false);
    expect(settings.set(id, 120 as never).ok).toBe(false);

    expect(settings.set(id, "120").ok).toBe(true);
    expect(readPhysicsHz(boot())).toBe(120);
    expect(settings.set(id, "30").ok).toBe(true);
    expect(readPhysicsHz(boot())).toBe(30);
    // An explicit 60 stays saved, so a later default cannot move it.
    expect(settings.set(id, "60").ok).toBe(true);
    expect(JSON.parse(saved.get(SETTINGS_STORAGE_KEY)!).values[id]).toBe("60");

    // A saved value the app cannot take falls back to 60 Hz, never 120.
    saved.set(SETTINGS_STORAGE_KEY, JSON.stringify({ version: 1, values: { [id]: "240" } }));
    expect(readPhysicsHz(boot())).toBe(60);

    // No preset chooses 120 Hz.
    const app = getAppSettings();
    registerFlightSettings(app);
    for (const preset of app.listPresets()) expect(preset.values[id], preset.id).not.toBe("120");
  });
});
