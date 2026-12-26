// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state = {
    latDeg: 35,
    lonDeg: -110,
    altMeters: 3048,
    headingRad: 0,
    northVelocityFps: 700,
    eastVelocityFps: 0,
    verticalSpeedFps: 0,
    rollRad: 0,
    pitchRad: 0.03,
    airspeedKts: 420,
    throttleNorm: 0.85,
  };
  const createRegionLease = (request: import("foss-earth/runtime").TerrainRegionOptions) => {
    const progress: import("foss-earth/runtime").TerrainRegionProgress = {
      state: "ready",
      minimumReady: true,
      finalReady: true,
      readyTiles: 1,
      totalTiles: 1,
      pendingTiles: 0,
      estimatedRemainingMs: null,
      reason: null,
      groundHeightMeters: 250,
      sourceGeneration: 1,
    };
    let released = false;
    return {
      read: () => progress,
      update: vi.fn(() => queueMicrotask(() => { if (!released) request.onProgress?.(progress); })),
      release: vi.fn(() => { released = true; }),
      setVisible: vi.fn(),
    };
  };
  let onStepCb: ((s: typeof state, dt: number) => void) | undefined;
  let onDiscontinuityCb: (() => void) | undefined;
  return {
    state,
    properties: {} as Record<string, number>,
    setOnStep: (cb: ((s: typeof state, dt: number) => void) | undefined) => { onStepCb = cb; },
    getOnStep: () => onStepCb,
    setOnDiscontinuity: (cb: (() => void) | undefined) => { onDiscontinuityCb = cb; },
    triggerDiscontinuity: () => onDiscontinuityCb?.(),
    sdk: {
      getSimTime: () => 12.5,
      setPropertyValue: vi.fn((property: string, value: number) => {
        mocks.properties[property] = value;
      }),
      run: vi.fn(() => true),
      getPropertyValue: vi.fn((property: string) => {
        if (property in mocks.properties) return mocks.properties[property]!;
        if (property === "fcs/throttle-cmd-norm") return 0.85;
        if (property === "gear/gear-cmd-norm") return 0;
        if (property.endsWith("/set-running")) return 1;
        return 0;
      }),
      createPropertyBatch: vi.fn((paths: readonly string[]) => ({
        missing: [] as string[],
        read: vi.fn((target = new Float64Array(paths.length)) => {
          paths.forEach((path, index) => {
            target[index] = mocks.sdk.getPropertyValue(path);
          });
          return target;
        }),
        write: vi.fn((values: ArrayLike<number>) => {
          paths.forEach((path, index) => mocks.sdk.setPropertyValue(path, values[index]!));
        }),
        dispose: vi.fn(),
      })),
    },
    disposeSdk: vi.fn(),
    runtime: {
      renderer: {
        requested: "webgl2",
        mode: "webgl2",
        engine: { getInfo: () => ({ vendor: "Test GPU", renderer: "Test renderer", version: "WebGL 2" }) },
      },
      status: { mode: "fallback" },
      scene: { onAfterRenderObservable: { add: () => null, remove: () => true } },
      getViewState: () => null,
      onDeviceLost: vi.fn(() => () => {}),
      onDeviceRestored: vi.fn(() => () => {}),
      engine: { getFps: () => 60 },
      geospatialCamera: null,
      prepareTerrain: vi.fn(async (request: { altitudeMeters?: number }) => ({
        groundHeightMeters: 250,
        altitudeMeters: request.altitudeMeters ?? 3048,
      })),
      prepareTerrainRegion: vi.fn(createRegionLease),
      surface: { sample: vi.fn(() => null) },
      getWorldRoot: () => ({ setEnabled: vi.fn() }),
      sky: { getEnvironment: () => null, subscribe: () => () => {}, setGroundLights: vi.fn(), setGroundLightReceiver: vi.fn() },
      registerFocusPoint: vi.fn(() => () => {}),
      setSimViewState: vi.fn(),
      setSimTick: vi.fn(),
      setSimRunning: vi.fn(),
      getGoogleTerrainDetailState: vi.fn(() => null),
      getTileMetrics: vi.fn(() => null),
      getMapDownloadBytesPerSecond: vi.fn(() => 0),
      subscribeStatus: vi.fn(() => () => {}),
      isStreamingTiles: () => false,
      onTilesStreamingChange: vi.fn(() => () => {}),
      onRasterDetailFeedback: vi.fn(() => () => {}),
      onDetailAdjusted: vi.fn(() => () => {}),
      getRasterDetailFeedback: vi.fn(() => null),
      setRasterDetailTarget: vi.fn(),
      setGoogleTerrainDetailTarget: vi.fn(),
      requestRender: vi.fn(),
      destroy: vi.fn(),
    },
    aircraft: {
      root: {},
      setViewMode: vi.fn(),
      getViewMode: () => "third",
      toggleViewMode: vi.fn(),
      setNearClipMeters: vi.fn(),
      orbitChaseCamera: vi.fn(),
      zoomChaseCamera: vi.fn(),
      dispose: vi.fn(),
      modelRoot: {},
      setModelLoaded: vi.fn(),
      getChaseDistanceMeters: () => 14,
      thirdPersonCamera: { position: { y: 2.2, length: () => Math.hypot(2.2, 14) } },
      firstPersonCamera: { id: "cockpit-camera" },
    },
    aircraftModel: {
      root: {},
      getState: () => ({ aircraftId: "f-35b", lodId: "auto", activeLodId: "lod3", status: "ready", triangles: 876, error: null }),
      getRig: () => null,
      setAircraft: vi.fn(),
      setLod: vi.fn(),
      setRenderStowedGear: vi.fn(),
      setWindowTint: vi.fn(),
      updateGearVisibility: vi.fn(),
      refreshAutoLod: vi.fn(),
      dispose: vi.fn(),
    },
    terrainContact: {
      update: vi.fn(() => true),
      reset: vi.fn(),
      getRelocationProposal: vi.fn(() => null),
      declineRelocation: vi.fn(),
      acceptRelocation: vi.fn(),
      ignoreTerrainOverlap: vi.fn(),
      isTerrainIgnored: vi.fn(() => false),
      dispose: vi.fn(),
    },
    visibleMeshCollision: { update: vi.fn(() => false), reset: vi.fn(), dispose: vi.fn(), setTerrainOverlapIgnored: vi.fn() },
    physics: {
      reset: vi.fn(),
      setPaused: vi.fn(),
      onDiscontinuity: vi.fn((cb: () => void) => {
        mocks.setOnDiscontinuity(cb);
        return () => mocks.setOnDiscontinuity(undefined);
      }),
      update: vi.fn((dt: number, applyInputs: () => void) => {
        applyInputs();
        mocks.getOnStep()?.(state, dt);
        return state;
      }),
      getLatestState: () => state,
      getFault: () => null,
      getGroundImpact: () => null,
      getTimeAccounting: () => ({
        physicsHz: 60,
        dtSeconds: 1 / 60,
        maxStepsPerUpdate: 3,
        receivedSeconds: 0,
        acceptedSteps: 0,
        simulatedSeconds: 0,
        discardedSeconds: 0,
        catchUpDiscardedSeconds: 0,
        pendingSeconds: 0,
      }),
    },
  };
});

vi.mock("foss-earth/runtime", () => ({
  createBabylonRuntime: async () => {
    const { createFrameProfileSession } = await import("@foss-earth/renderer/babylon");
    const scene = new Proxy({}, { get: () => ({ add: () => null, remove: () => true }) });
    return Object.assign(mocks.runtime, {
      frameProfile: createFrameProfileSession({ scene: scene as never, engine: { getCaps: () => ({}) } as never, now: () => performance.now() }),
    });
  },
  RASTER_BASE_MAP_SOURCES: [],
  TERRAIN_SOURCES: [],
  resolveTerrainSource: vi.fn(),
  resolveRasterBaseMapSource: vi.fn(),
  resolveMapRuntimeConfig: () => ({ rasterBaseMap: { id: "usgs-imagery", label: "USGS Imagery" } }),
  applyRendererChoice: vi.fn(),
  setMapSourcePreference: vi.fn(),
  setTerrainSourcePreference: vi.fn(),
}));
vi.mock("foss-earth/input", () => ({
  loadInputModePreference: () => "mouse",
  loadInputSensitivityPreference: () => ({}),
  loadOrbitInvertSettings: () => ({ invertYaw: false, invertPitch: false, recenterMode: "hold" }),
  saveOrbitInvertSettings: vi.fn(),
}));
vi.mock("./jsbsim/createJsbsimRuntime", () => ({
  createJsbsimRuntime: vi.fn(async (options: { aircraftId?: string }) => ({
    physicsHz: 60,
    identity: {
      aircraftId: options.aircraftId ?? "cessna-172",
      engineModel: null,
      build: {
        package: { name: "@felipegalind0/jsbsim", version: "1.2.4" },
        native: { commit: "a".repeat(40), dirty: false },
        sdk: { commit: "a".repeat(40), dirty: false },
      },
      assets: { moduleUrl: "https://example.test/m.js", wasmUrl: "https://example.test/m.wasm" },
    },
    sdk: mocks.sdk,
    dispose: mocks.disposeSdk,
  })),
}));
vi.mock("@0sfs/ground-contact/ecefBridge", () => ({ readFlightState: () => mocks.state }));
vi.mock("@0sfs/ground-contact/floatingOrigin", () => ({
  createFloatingOrigin: () => ({ aircraftRoot: { setEnabled: vi.fn() }, apply: vi.fn(), getOriginEcef: () => ({ x: 1, y: 2, z: 3 }), getWorldFromEcef: () => null, dispose: vi.fn() }),
}));
vi.mock("./hud/flightCompass", () => ({ createFlightCompass: () => ({ update: vi.fn(), destroy: vi.fn() }) }));
vi.mock("./combat/projectileView", () => ({ createProjectileView: () => ({ update: vi.fn(), dispose: vi.fn() }) }));
vi.mock("@0sfs/aircraft/createPlaceholderAircraft", () => ({ createPlaceholderAircraft: () => mocks.aircraft }));
vi.mock("@0sfs/aircraft/createAircraftModel", () => ({ createAircraftModel: () => mocks.aircraftModel }));
vi.mock("./condensation/createCondensationVisuals");
vi.mock("@0sfs/aircraft/createAircraftLights", () => ({ createAircraftLights: () => ({ refresh: vi.fn(), dispose: vi.fn() }) }));
vi.mock("@0sfs/aircraft/aircraftAnimation", () => ({ applyAircraftRig: vi.fn(), readControlSurfaceState: vi.fn(() => ({ gearDownNorm: 0 })) }));
vi.mock("./physics/fixedStepLoop", () => ({
  HARD_GROUND_IMPACT_FAULT: "Hard ground impact. Reposition the aircraft to recover.",
  createFixedStepPhysicsLoop: vi.fn((_step: unknown, onStep?: (s: typeof mocks.state, dt: number) => void) => {
    mocks.setOnStep(onStep);
    return mocks.physics;
  }),
}));
vi.mock("@0sfs/ground-contact/terrainContact", () => ({ createTerrainContact: () => mocks.terrainContact }));
vi.mock("@0sfs/ground-contact/visibleMeshCollision", () => ({ createVisibleMeshCollision: () => mocks.visibleMeshCollision }));
vi.mock("@0sfs/controls/flightCameraInput", () => ({ attachFlightCameraInput: () => vi.fn() }));
vi.mock("./hud/flightHud", () => ({
  createFlightHud: () => ({
    update: vi.fn(),
    destroy: vi.fn(),
    refreshVtolConversion: vi.fn(),
    refreshFlaps: vi.fn(),
    setLayout: vi.fn(),
    setReadingTints: vi.fn(),
    isPilotHolding: vi.fn(() => false),
  }),
}));
vi.mock("./hud/createFlightHudBar", () => ({
  createFlightHudBar: (container: HTMLElement) => {
    const instrumentSlot = container.appendChild(document.createElement("span"));
    instrumentSlot.className = "flight-toolbar-instruments";
    return { update: vi.fn(), destroy: vi.fn(), mountInputMethod: () => () => {}, setLayout: vi.fn(), instrumentSlot };
  },
}));
vi.mock("./jsbsim/resetFlightLocation", () => ({ resetFlightLocation: vi.fn(() => mocks.state) }));
vi.mock("./jsbsim/savedFlight", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./jsbsim/savedFlight")>();
  return { ...actual, captureSavedFlight: vi.fn(() => null), restoreSavedFlight: vi.fn(() => mocks.state) };
});
vi.mock("@0sfs/fuel/createExternalTankVisuals", () => ({
  createExternalTankVisuals: () => ({ ready: Promise.resolve(), sync: vi.fn(), jettison: vi.fn(), update: vi.fn(), setLifetimeSeconds: vi.fn(), setMaxDetachedTanks: vi.fn(), resetDetached: vi.fn(), dispose: vi.fn() }),
}));
vi.mock("@0sfs/stores/createStoreVisuals", () => ({
  createStoreVisuals: () => ({ sync: vi.fn(), poseDoors: vi.fn(() => true), jettison: vi.fn(), update: vi.fn(), fitAirframe: vi.fn(() => ({ meshes: [], reveal: vi.fn(), dispose: vi.fn() })), setLifetimeSeconds: vi.fn(), setMaxDetachedStores: vi.fn(), resetDetached: vi.fn(), dispose: vi.fn() }),
}));
vi.mock("@0sfs/sound/createTireAudio", () => ({
  createTireAudio: () => ({ setEnabled: vi.fn(), setPaused: vi.fn(), setVolume: vi.fn(), update: vi.fn(), dispose: vi.fn(), getStatus: () => null }),
}));
vi.mock("@0sfs/sound/createFlightAudio", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@0sfs/sound/createFlightAudio")>();
  return { ...actual, createFlightAudio: vi.fn(actual.createFlightAudio) };
});
vi.mock("@0sfs/sound/jsbsimAudioAdapter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@0sfs/sound/jsbsimAudioAdapter")>();
  return { ...actual, createJsbsimAudioAdapter: vi.fn(actual.createJsbsimAudioAdapter) };
});
vi.mock("@0sfs/ground-contact/createCollisionDebugOverlay", () => ({
  createCollisionDebugOverlay: () => ({ setEnabled: vi.fn(), update: vi.fn(), dispose: vi.fn(), legend: () => ({ bodyProbes: 0, wheels: 0, structures: 0 }) }),
}));
vi.mock("@0sfs/ground-contact/createWheelSpinDebugOverlay", () => ({
  createAircraftWheelDebugOverlay: () => ({ setEnabled: vi.fn(), update: vi.fn(), dispose: vi.fn() }),
}));
vi.mock("@0sfs/ground-contact/createWheelSpinExperiment", () => ({
  createWheelSpinExperiment: () => ({ step: vi.fn(), reset: vi.fn(), getStates: () => [] }),
}));
vi.mock("./diagnostics/createForcesDebugOverlay", () => ({
  createForcesDebugOverlay: () => ({ setSettings: vi.fn(), update: vi.fn(), dispose: vi.fn() }),
}));

import { getAppSettings, resetAppSettings, SETTINGS_STORAGE_KEY } from "foss-earth/settings";
import { createFlightSimApp } from "./createFlightSimApp";

async function mountApp(initialStorage: Array<[string, string]> = []) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>(initialStorage);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [] });
  const root = document.createElement("div");
  document.body.append(root);
  let app!: Awaited<ReturnType<typeof createFlightSimApp>>;
  await act(async () => { app = await createFlightSimApp(root); });
  return { root, app, storage };
}

async function openTab(root: HTMLElement, label: string): Promise<void> {
  const existing = [...root.querySelectorAll<HTMLButtonElement>(".foss-earth-tab-button")]
    .find((b) => b.textContent?.trim() === label);
  if (existing) {
    await act(async () => { existing.click(); });
    return;
  }
  const launcher =
    root.querySelector<HTMLButtonElement>('[aria-label="Open right panel"]')
    ?? root.querySelector<HTMLButtonElement>('.foss-earth-tab-strip [aria-label="Open new tab"]')!;
  await act(async () => launcher.click());
  const item = Array.from(root.querySelectorAll<HTMLButtonElement>(".foss-earth-new-tab-choice"))
    .find((button) => button.textContent?.trim() === label);
  if (!item) throw new Error(`Tab "${label}" not found`);
  await act(async () => item.click());
}

describe("createFlightSimApp F-35B vertical-accel pitch & local acceleration wiring", () => {
  let canvasSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetAppSettings();
    vi.clearAllMocks();
    canvasSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      new Proxy({}, { get: () => () => undefined }) as unknown as CanvasRenderingContext2D,
    );
    mocks.properties = {
      "accelerations/Nx": 0,
      "accelerations/Ny": 0,
      "accelerations/Nz": 2.0,
      "accelerations/n-pilot-z-norm": -2.0,
      "attitude/phi-rad": Math.PI / 3, // 60° bank
      "attitude/theta-rad": 0,
      "accelerations/gravity-ft_sec2": 32.174,
      "aero/alpha-rad": 0.08,
      "velocities/q-rad_sec": 0.05,
      "aero/qbar-psf": 500,
      "velocities/vt-fps": 700,
      "velocities/mach": 0.65,
      "inertia/weight-lbs": 40000,
      "fcs/tef-pos-rad": 0,
      "fcs/elevator-pos-norm": -0.1,
      "fcs/stovl-pos-norm": 0,
      "fcs/fbw-enabled": 1,
      "fcs/pitch-trim-cmd-norm": -0.059,
      "accelerations/qdot-rad_sec2": 0.25,
    };
  });

  afterEach(() => {
    canvasSpy.mockRestore();
    document.body.innerHTML = "";
    resetAppSettings();
  });

  it("defaults F-35B to vertical-accel, owns pitch trim exclusively, toggles Legacy live, and feeds CG local acceleration to G-forces tab", async () => {
    const t = await mountApp([["osfs.aircraft", "f-35b"]]);
    try {
      const tick = mocks.runtime.setSimTick.mock.calls.at(-1)![0] as (dt: number) => void;

      // Aircraft -> Flight controls exposes Pitch law with default vertical-accel.
      await openTab(t.root, "Aircraft");
      const section = t.root.querySelector<HTMLElement>('[data-settings-section="aircraft/flight-controls"]')!;
      expect(section.textContent).toContain("Pitch law");
      const radios = Array.from(
        section.querySelectorAll<HTMLInputElement>('[data-parameter="osfs.aircraft.pitchMode"] input[type="radio"]'),
      );
      expect(radios.map((r) => r.value)).toEqual(["vertical-accel", "legacy"]);
      expect(radios.find((r) => r.checked)?.value).toBe("vertical-accel");

      // Step airborne ticks: external pitch mode = 1, trim stands down (unchanged at -0.059).
      await act(async () => {
        tick(1 / 60);
        tick(1 / 60);
      });
      expect(mocks.properties["fcs/pitch-law-mode"]).toBe(1);
      expect(Number.isFinite(mocks.properties["fcs/pitch-external-cmd-norm"])).toBe(true);
      expect(Math.abs(mocks.properties["fcs/pitch-external-cmd-norm"]!)).toBeLessThanOrEqual(1);
      expect(mocks.properties["fcs/pitch-trim-cmd-norm"]).toBeCloseTo(-0.059, 4);

      // G-forces tab renders live CG local acceleration (60° bank, Nz=2 -> Vertical ~0.00 g, Horizontal ~1.73 g).
      await openTab(t.root, "G-forces");
      const localRow = t.root.querySelector<HTMLElement>("[data-local-acceleration-row]");
      expect(localRow).not.toBeNull();
      expect(localRow!.dataset.available).toBe("true");
      expect(localRow!.querySelector<HTMLElement>('[data-value="vertical"]')?.textContent).toBe("+0.00 g");
      expect(localRow!.querySelector<HTMLElement>('[data-value="horizontal"]')?.textContent).toBe("1.73 g");

      // Switch to Legacy live: persists, sets fcs/pitch-law-mode = 0, command = 0, and releases pitch trim.
      await openTab(t.root, "Aircraft");
      const legacyRadio = t.root.querySelector<HTMLInputElement>(
        '[data-parameter="osfs.aircraft.pitchMode"] input[type="radio"][value="legacy"]',
      )!;
      await act(async () => { legacyRadio.click(); });
      expect(getAppSettings().get("osfs.aircraft.pitchMode")).toBe("legacy");
      expect(JSON.parse(t.storage.get(SETTINGS_STORAGE_KEY)!).values["osfs.aircraft.pitchMode"]).toBe("legacy");

      await act(async () => { tick(1 / 60); });
      expect(mocks.properties["fcs/pitch-law-mode"]).toBe(0);
      expect(mocks.properties["fcs/pitch-external-cmd-norm"]).toBe(0);

      // Discontinuity callback refreshes local acceleration cleanly without throwing.
      mocks.properties["accelerations/Nz"] = 1.0;
      mocks.properties["attitude/phi-rad"] = 0;
      await act(async () => { mocks.triggerDiscontinuity(); });
    } finally {
      await act(async () => t.app.destroy());
    }
  });

  it("omits F-35B pitchMode UI and never writes externalPitch properties on Cessna 172", async () => {
    const t = await mountApp([["osfs.aircraft", "cessna-172"]]);
    try {
      const tick = mocks.runtime.setSimTick.mock.calls.at(-1)![0] as (dt: number) => void;
      await act(async () => { tick(1 / 60); });
      await openTab(t.root, "Aircraft");
      expect(t.root.querySelector('[data-parameter="osfs.aircraft.pitchMode"]')).toBeNull();
      expect(mocks.sdk.setPropertyValue).not.toHaveBeenCalledWith("fcs/pitch-law-mode", expect.anything());
      expect(mocks.sdk.setPropertyValue).not.toHaveBeenCalledWith("fcs/pitch-external-cmd-norm", expect.anything());
    } finally {
      await act(async () => t.app.destroy());
    }
  });
});
