// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BabylonRuntimeStatus } from "foss-earth/runtime";
import { getAppSettings, resetAppSettings } from "foss-earth/settings";
import { privateMapDetailController } from "../mapDetailTesting";
import { registerFlightSettings } from "../settings/registerFlightSettings";
import { compassPoint, createFlightHudBar, type FlightHudBarOptions } from "./createFlightHudBar";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    clear: () => values.clear(),
  });
});
// The input mode lives in the app's settings registry: each test starts a fresh one.
afterEach(() => { document.body.replaceChildren(); window.localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); resetAppSettings(); });

function createTestHud(overrides: Partial<FlightHudBarOptions> = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const hud = createFlightHudBar(container, {
    renderActivity: {
      getMapDownloadBytesPerSecond: () => 0,
      onMapDownloadRateChange: () => vi.fn(),
      isStreamingTiles: () => false,
      onTilesStreamingChange: () => vi.fn(),
      isRendering: () => false,
      onActiveRenderChange: () => vi.fn(),
    },
    rendererMode: "webgl2",
    runtimeStatus: {
      mode: "raster-basemap",
      terrainSource: { id: "mapterhorn", label: "Mapterhorn Terrain" },
    } as BabylonRuntimeStatus,
    onPausedChange: vi.fn(),
    mapDetail: privateMapDetailController(null),
    onSettingsClick: vi.fn(), onDebugClick: vi.fn(), onInputMethodClick: vi.fn(),
    onBugReportClick: vi.fn(),
    onRendererClick: vi.fn(), onMapClick: vi.fn(), onStatusClick: vi.fn(),
    onInputModeChange: vi.fn(), onInputSensitivityChange: vi.fn(),
    ...overrides,
  });
  return { container, hud };
}

it.each(["webgpu", "webgl2"] as const)("keeps the idle %s renderer button neutral", rendererMode => {
  const { container, hud } = createTestHud({ rendererMode });
  const button = container.querySelector<HTMLElement>("#flightRendererButton")!;
  expect(button.dataset.renderState).toBe("idle");
  expect(button.matches(".hud-chip--good, .hud-chip--bad, .is-rendering")).toBe(false);
  hud.destroy();
});

it("disables resume while a replacement aircraft loads and restores it afterwards", () => {
  const onPausedChange = vi.fn();
  const { container, hud } = createTestHud({ onPausedChange });
  const pause = container.querySelector<HTMLButtonElement>("#flightPauseButton")!;
  hud.update({ latDeg: 0, lonDeg: 0, altMeters: 1000, headingRad: 0 } as never,
    { mode: "fallback" } as BabylonRuntimeStatus, 60, true);
  hud.setResumeBlocked!(true);
  expect(pause.disabled).toBe(true);
  expect(pause.getAttribute("aria-label")).toBe("Resume simulation");
  pause.click();
  expect(onPausedChange).not.toHaveBeenCalled();
  hud.setResumeBlocked!(false);
  expect(pause.disabled).toBe(false);
  pause.click();
  expect(onPausedChange).toHaveBeenCalledWith(false);
  hud.destroy();
});

it("names another page's tabs and pause, and has no settings or bug report button without their tabs", () => {
  const onPausedChange = vi.fn();
  const { container, hud } = createTestHud({
    label: "Replay controls",
    pauseTitles: { pause: "Pause the replay", resume: "Play the replay" },
    tabNames: { fps: "Renderer", position: "Map" },
    onSettingsClick: undefined, onBugReportClick: undefined, onPausedChange,
  });
  expect(container.querySelector(".hud-bar")?.getAttribute("aria-label")).toBe("Replay controls");
  const pause = container.querySelector<HTMLButtonElement>("#flightPauseButton")!;
  hud.update({ latDeg: 0, lonDeg: 0, altMeters: 1000, headingRad: 0, pitchRad: 0 }, { mode: "fallback" } as BabylonRuntimeStatus, 60, true);
  expect(pause.title).toBe("Play the replay");
  pause.click();
  expect(onPausedChange).toHaveBeenLastCalledWith(false);
  expect(pause.getAttribute("aria-label")).toBe("Pause the replay");
  expect(container.querySelector("#flightFps")?.getAttribute("title")).toBe("Rendered frames per second. Click to show or hide the Renderer tab.");
  expect(container.querySelector("#flightShellStatus")?.getAttribute("title")).toBe("Latitude, longitude, altitude and heading. Click to show or hide the Map tab.");
  expect(container.querySelector<HTMLButtonElement>("#flightSettingsButton")!.hidden).toBe(true);
  expect(container.querySelector<HTMLButtonElement>("#flightBugReportButton")!.hidden).toBe(true);
  hud.destroy();
});

describe("flight HUD fullscreen and log buttons", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "fullscreenEnabled");
    Reflect.deleteProperty(document.documentElement, "requestFullscreen");
  });

  it("hides fullscreen where the browser has none and pins the game log", () => {
    let pinned = false;
    const { container, hud } = createTestHud({ onLogToggle: () => (pinned = !pinned) });
    expect(container.querySelector<HTMLButtonElement>("#flightFullscreenButton")!.hidden).toBe(true);
    const logButton = container.querySelector<HTMLButtonElement>("#flightLogButton")!;
    expect(logButton.hidden).toBe(false);

    logButton.click();
    expect(logButton.getAttribute("aria-pressed")).toBe("true");
    logButton.click();
    expect(logButton.getAttribute("aria-pressed")).toBe("false");
    hud.destroy();
  });

  it("requests fullscreen without browser navigation UI", () => {
    Object.defineProperty(document, "fullscreenEnabled", { configurable: true, value: true });
    const requestFullscreen = vi.fn(async () => {});
    document.documentElement.requestFullscreen = requestFullscreen;
    const { container, hud } = createTestHud();
    const button = container.querySelector<HTMLButtonElement>("#flightFullscreenButton")!;
    expect(button.hidden).toBe(false);
    expect(container.querySelector<HTMLButtonElement>("#flightLogButton")!.hidden).toBe(true);

    button.click();
    expect(requestFullscreen).toHaveBeenCalledWith({ navigationUI: "hide" });
    hud.destroy();
  });
});
describe("flight input method selector", () => {
  it("toggles Controls from the button, and the section loads, offers and persists the pointer mode", () => {
    window.localStorage.setItem("foss-earth.inputMode", "mouse");
    const container = document.createElement("div");
    document.body.append(container);
    const onInputModeChange = vi.fn();
    const mapDetail = privateMapDetailController(null);
    mapDetail.setRecommendationContext({ rendererDefaultErrorPx: 20, rendererMode: "webgl2" });
    const onSettingsClick = vi.fn();
    const onDebugClick = vi.fn();
    const onInputMethodClick = vi.fn();
    const onRendererClick = vi.fn();
    const onMapClick = vi.fn();
    const onStatusClick = vi.fn();
    let activityListener: (active: boolean) => void = () => {};
    const unsubscribe = vi.fn();
    const unsubscribeStreaming = vi.fn();
    let streamingListener: (streaming: boolean) => void = () => {};
    const hud = createFlightHudBar(container, {
      renderActivity: {
        getMapDownloadBytesPerSecond: () => 0,
        onMapDownloadRateChange: () => vi.fn(),
        isStreamingTiles: () => true,
        onTilesStreamingChange: (listener) => { streamingListener = listener; return unsubscribeStreaming; },
        isRendering: () => true,
        onActiveRenderChange: (listener) => { activityListener = listener; return unsubscribe; },
      },
      rendererMode: "webgl2",
      runtimeStatus: {
        mode: "raster-basemap",
        rasterBaseMap: { id: "usgs-imagery", label: "USGS Imagery" },
        terrainSource: { id: "mapterhorn", label: "Mapterhorn Terrain" },
      } as BabylonRuntimeStatus,
      onPausedChange: vi.fn(),
      mapDetail,
      onSettingsClick,
      onBugReportClick: vi.fn(),
      onDebugClick,
      onInputMethodClick,
      onRendererClick,
      onMapClick,
      onStatusClick,
      onInputModeChange, onInputSensitivityChange: vi.fn(),
    });
    expect(onInputModeChange).toHaveBeenLastCalledWith("mouse");
    expect(container.querySelector("#flightControlsButton")).toBeNull();
    const button = container.querySelector<HTMLButtonElement>("#inputModeButton")!;
    button.click();
    expect(onInputMethodClick).toHaveBeenCalledOnce();
    expect(container.querySelector("#inputModeMenu")).toBeNull();
    // jsdom has a fine pointer and no touchscreen: a desktop, so no Touch part.
    const section = document.createElement("div");
    // A radio fires change only once it is in the document.
    document.body.append(section);
    const unmountSection = hud.mountInputMethod(section);
    // "Pointer [Mouse / Trackpad] ?", FOSS Earth's segmented track.
    const pointer = section.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Pointer"]')!;
    expect(pointer.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    expect(section.querySelector("[data-mode=touch]")).toBeNull();
    expect(section.querySelectorAll(".gesture-card")).toHaveLength(2);
    expect(section.textContent).not.toContain("Debug wheel events");
    pointer.querySelector<HTMLInputElement>('input[value="trackpad"]')!.click();
    expect(onInputModeChange).toHaveBeenLastCalledWith("trackpad");
    expect(getAppSettings().get("input.mode")).toBe("trackpad");
    expect(button.getAttribute("aria-label")).toBe("Trackpad mode. Show or hide input settings");
    expect(section.querySelector('[aria-label="Two-finger swipe to orbit"]')).not.toBeNull();
    unmountSection();
    expect(section.childElementCount).toBe(0);
    section.remove();
    const rendererButton = container.querySelector<HTMLElement>("#flightRendererButton")!;
    expect(rendererButton.classList.contains("is-rendering")).toBe(true);
    // Frames drawn one at a time stop and start rendering every frame, so the button waits a moment before it says idle.
    vi.useFakeTimers();
    activityListener(false);
    expect(rendererButton.dataset.renderState).toBe("rendering");
    vi.advanceTimersByTime(1000);
    vi.useRealTimers();
    expect(rendererButton.dataset.renderState).toBe("idle");
    expect(rendererButton.classList.contains("is-rendering")).toBe(false);
    activityListener(true);
    expect(rendererButton.dataset.renderState).toBe("rendering");
    // The World detail rail, then the download speed and basemap as one
    // button, then its credit link end the bar, at the bottom-right corner.
    const hudBar = container.querySelector(".hud-bar")!;
    const mapSource = hudBar.lastElementChild!;
    expect(mapSource.id).toBe("flightMapSourceSlot");
    const mapChip = mapSource.querySelector<HTMLElement>(".map-source-hud__chip")!;
    const mapButton = mapChip.querySelector<HTMLButtonElement>(".map-source-hud__provider")!;
    expect(Array.from(mapChip.children, (child) => child.className)).toEqual([
      "map-source-hud__provider",
      "map-source-hud__credit",
    ]);
    expect(mapButton.firstElementChild?.className).toBe("map-download-speed");
    expect(mapChip.querySelector(".map-download-speed")?.textContent).toBe("000MB/s");
    expect(mapChip.previousElementSibling?.classList.contains("map-detail-control")).toBe(true);
    expect(mapChip.nextElementSibling).toBeNull();
    expect(mapButton.querySelector(".map-source-label")?.textContent).toBe("USGS Imagery");
    // Pairing a phone lives in the panel's Remote Control tab, not in the bar.
    expect(container.querySelector("#flightPhoneButton")).toBeNull();
    // The renderer, basemap and position chips toggle their tabs; none pops up a menu.
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(container.querySelector("[aria-haspopup]")).toBeNull();
    rendererButton.click();
    expect(onRendererClick).toHaveBeenCalledOnce();
    mapButton.click();
    expect(onMapClick).toHaveBeenCalledOnce();
    const status = container.querySelector<HTMLButtonElement>("#flightShellStatus")!;
    expect(status).toBeInstanceOf(HTMLButtonElement);
    status.click();
    expect(onStatusClick).toHaveBeenCalledOnce();
    expect(mapChip.classList.contains("is-streaming")).toBe(true);
    activityListener(false);
    expect(mapChip.classList.contains("is-streaming")).toBe(true);
    streamingListener(false);
    expect(mapChip.classList.contains("is-streaming")).toBe(false);
    streamingListener(true);
    expect(mapChip.classList.contains("is-streaming")).toBe(true);
    hud.update({ latDeg: 0, lonDeg: 0, headingRad: 0 } as never, {
      mode: "raster-basemap",
      terrainSource: { id: "mapterhorn", label: "Mapterhorn Terrain" },
    } as BabylonRuntimeStatus, 59.6, false);
    expect(container.querySelector("#flightFps")?.textContent).toBe("FPS 60");
    expect(container.querySelector("#flightFps")).toBeInstanceOf(HTMLButtonElement);
    expect(container.querySelector(".hud-bar #flightFps")).toBe(container.querySelector("#flightFps"));
    hud.update({ latDeg: 0, lonDeg: 0, headingRad: 0 } as never, {
      mode: "raster-basemap",
      terrainSource: { id: "mapterhorn", label: "Mapterhorn Terrain" },
    } as BabylonRuntimeStatus, 59.6, true);
    expect(container.querySelector("#flightFps")?.textContent).toBe("FPS 60");
    container.querySelector<HTMLButtonElement>("#flightFps")!.click();
    expect(onDebugClick).toHaveBeenCalledOnce();
    container.querySelector<HTMLButtonElement>("#flightSettingsButton")!.click();
    expect(onSettingsClick).toHaveBeenCalledOnce();
    hud.update({ latDeg: 0, lonDeg: 0, headingRad: 0 } as never, {
      mode: "google-tiles",
      terrainSource: { id: "mapterhorn", label: "Mapterhorn Terrain" },
    } as BabylonRuntimeStatus, 60, false);
    expect(mapButton.querySelector(".map-source-label")?.textContent).toBe("3D Tiles");
    expect(status.textContent).toBe("0.0000°N 0.0000°E h000°");
    // The rail is the shared one, driven by the app's detail controller.
    mapDetail.setActiveSource({ key: "google", availability: "ready" });
    mapDetail.updatePolicy({ kind: "google", finestErrorPx: 16, coarsestErrorPx: 4096, defaultValue: 16 });
    const terrainDetailSlider = container.querySelector<HTMLInputElement>(".map-detail-control__slider")!;
    expect(terrainDetailSlider.getAttribute("aria-label")).toBe("World detail for this session");
    expect(terrainDetailSlider.value).toBe("4");
    terrainDetailSlider.value = "10";
    terrainDetailSlider.dispatchEvent(new Event("input"));
    expect(mapDetail.getState()).toMatchObject({ sessionOverride: 1024, requestedTarget: 1024 });
    // The coarse end is a value like any other, not a reset.
    terrainDetailSlider.value = "12";
    terrainDetailSlider.dispatchEvent(new Event("input"));
    expect(mapDetail.getState()).toMatchObject({ sessionOverride: 4096 });
    hud.destroy();
    expect(unsubscribeStreaming).toHaveBeenCalledOnce();
    expect(mapChip.classList.contains("is-streaming")).toBe(false);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(container.children).toHaveLength(0);
  });
});

describe("flight bug-report shortcut", () => {
  it("uses measured room beside the map credit, honors its toolbar choices, and disconnects on teardown", () => {
    let barWidth = 800;
    let creditWidth = 120;
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("ResizeObserver", class {
      observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn();
    });
    const rect = (width: number): DOMRect => ({ width, height: 28, top: 0, left: 0, right: width, bottom: 28, x: 0, y: 0, toJSON() {} });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("hud-bar")) return rect(barWidth);
      if (this.id === "flightMapSourceSlot") return rect(Math.min(creditWidth, Number.parseFloat(this.style.maxWidth) || creditWidth));
      return rect(this.id === "flightShellStatus" ? 140 : 40);
    });
    const flush = (): void => { for (const callback of frames.splice(0)) callback(0); };
    const resize = (): void => { window.dispatchEvent(new Event("resize")); flush(); };
    const onBugReportClick = vi.fn();
    const { container, hud } = createTestHud({ onBugReportClick, onLogToggle: () => false });
    const button = container.querySelector<HTMLButtonElement>("#flightBugReportButton")!;
    const pause = container.querySelector<HTMLButtonElement>("#flightPauseButton")!;
    // The position readout precedes the bug report by default in old and current Earth (which moved the bug report before Settings).
    const status = container.querySelector<HTMLElement>("#flightShellStatus")!;
    const settings = getAppSettings();
    expect(settings.get("interface.toolbar.bugReport")).toBe("auto");
    expect(button.hasAttribute("data-hud-overflow-hidden")).toBe(false);
    button.click();
    expect(onBugReportClick).toHaveBeenCalledOnce();

    barWidth = 400; resize();
    expect(button.hasAttribute("data-hud-overflow-hidden")).toBe(true);
    expect(pause.hasAttribute("data-hud-overflow-hidden")).toBe(false);
    barWidth = 800; resize();
    expect(button.hasAttribute("data-hud-overflow-hidden")).toBe(false);
    // A long credit consumes room at the same viewport width.
    creditWidth = 500; resize();
    expect(button.hasAttribute("data-hud-overflow-hidden")).toBe(true);

    settings.set("interface.toolbar.bugReport", "on"); flush();
    expect(button.hasAttribute("data-hud-overflow-hidden")).toBe(false);
    settings.set("interface.toolbar.bugReport", "off"); flush();
    expect(button.hasAttribute("data-hud-choice-hidden")).toBe(true);
    creditWidth = 120;
    settings.setMany({ "interface.toolbar.bugReport": "auto", "interface.toolbar.editPriorities": true, "interface.toolbar.priority.bugReport": 1 }); flush();
    expect(button.hasAttribute("data-hud-choice-hidden")).toBe(false);
    expect(Number(button.style.order)).toBeLessThan(Number(status.style.order));
    settings.set("interface.toolbar.editPriorities", false); flush();
    expect(Number(button.style.order)).toBeGreaterThan(Number(status.style.order));

    hud.destroy();
    button.click();
    expect(onBugReportClick).toHaveBeenCalledOnce();
    expect(container.childElementCount).toBe(0);
  });
});

describe("flight HUD position readout", () => {
  const STATUS = { mode: "raster-basemap", terrainSource: { id: "mapterhorn", label: "Mapterhorn Terrain" } } as BabylonRuntimeStatus;
  // 1000 ft above sea level, over ground 100 m up.
  const STATE = { latDeg: 44.9778, lonDeg: -93.265, altMeters: 304.8, headingRad: 0 } as never;

  it("gives the altitude in feet, and marks latitude and longitude as Interface says", () => {
    registerFlightSettings(getAppSettings());
    const { container, hud } = createTestHud();
    const status = container.querySelector<HTMLButtonElement>("#flightShellStatus")!;

    hud.update(STATE, STATUS, 60, false, 100);

    expect(status.textContent).toBe("44.9778°N 93.2650°W 1000ft ASL h000°");
    expect(status.querySelector("svg")).toBeNull();

    getAppSettings().set("interface.position.coordinateLabels", "icons");
    expect(status.querySelectorAll("svg.hud-position__icon")).toHaveLength(2);
    getAppSettings().set("interface.position.coordinateLabels", "words");
    expect(status.textContent).toBe("lat 44.9778°N lon 93.2650°W 1000ft ASL h000°");
    hud.destroy();
  });

  it("measures the altitude from the ground under the aircraft when Interface says so", () => {
    registerFlightSettings(getAppSettings());
    const { container, hud } = createTestHud();
    const status = container.querySelector<HTMLButtonElement>("#flightShellStatus")!;
    hud.update(STATE, STATUS, 60, false, 100);

    getAppSettings().set("interface.position.altitude", "agl");
    expect(status.textContent).toBe("44.9778°N 93.2650°W 672ft AGL h000°");

    // No terrain has loaded under the aircraft.
    hud.update(STATE, STATUS, 60, false, null);
    expect(status.textContent).toBe("44.9778°N 93.2650°W —ft AGL h000°");
    hud.destroy();
  });

  it("measures above sea level from the geoid over Google 3D Tiles, which are drawn at ellipsoid heights", () => {
    registerFlightSettings(getAppSettings());
    const { container, hud } = createTestHud();
    const status = container.querySelector<HTMLButtonElement>("#flightShellStatus")!;

    hud.update(STATE, { ...STATUS, mode: "google-tiles" }, 60, false, 100);

    // FOSS Earth's sea level grid is on its way, so no ellipsoid height is passed off as one above sea level.
    expect(status.querySelector('[data-position-part="altitude"]')?.textContent).toBe("—ft ASL");
    hud.destroy();
  });

  it("measures above sea level from FOSS Earth's geoid over Google 3D Tiles, in both layouts, once the grid arrives", () => {
    registerFlightSettings(getAppSettings());
    let geoidMeters: number | null = null;
    const listeners = new Set<() => void>();
    const seaLevel = {
      read: vi.fn(() => ({ baseMeters: geoidMeters })),
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    const { container, hud } = createTestHud({ seaLevel });
    const status = container.querySelector<HTMLButtonElement>("#flightShellStatus")!;
    const altitude = () => status.querySelector('[data-position-part="altitude"]')?.textContent;
    hud.update(STATE, { ...STATUS, mode: "google-tiles" }, 60, false, 100);
    expect(altitude()).toBe("—ft ASL");
    expect(seaLevel.read).toHaveBeenCalledWith(expect.objectContaining({ latDeg: 44.9778, lonDeg: -93.265, heightDatum: "ellipsoid" }), expect.anything());

    // The geoid is 30.48 m below the ellipsoid here; the aircraft is 304.8 m above the ellipsoid.
    geoidMeters = -30.48;
    for (const listener of listeners) listener();
    expect(altitude()).toBe("1100ft ASL");
    hud.setLayout("compact");
    hud.update(STATE, { ...STATUS, mode: "google-tiles" }, 60, false, 100);
    expect(container.querySelector("#flightAltitude .flight-reading__value")?.textContent).toBe("1100");
    hud.destroy();
    expect(listeners.size).toBe(0);
  });
});

describe("flight HUD compact toolbar", () => {
  const STATUS = { mode: "raster-basemap", terrainSource: { id: "mapterhorn", label: "Mapterhorn Terrain" } } as BabylonRuntimeStatus;
  // 1000 ft above sea level, over ground 100 m up, heading 300° and 3° nose up.
  const STATE = { latDeg: 44.9778, lonDeg: -93.265, altMeters: 304.8, headingRad: 300 * Math.PI / 180, pitchRad: 3 * Math.PI / 180 } as never;
  const chip = (container: HTMLElement, id: string) => {
    const element = container.querySelector<HTMLButtonElement>(`#${id}`)!;
    return {
      element,
      value: () => element.querySelector(".flight-reading__value")?.textContent,
      label: () => element.querySelector(".flight-reading__label")?.textContent,
    };
  };

  it("splits the position into chips, each with its value over its label, that open Location", () => {
    registerFlightSettings(getAppSettings());
    const onStatusClick = vi.fn();
    const { container, hud } = createTestHud({ onStatusClick });
    const status = container.querySelector<HTMLButtonElement>("#flightShellStatus")!;
    const ids = ["flightLatLon", "flightAltitude", "flightHeading", "flightPitch"];
    expect(ids.map(id => chip(container, id).element.hidden)).toEqual([true, true, true, true]);
    expect(hud.instrumentSlot.hidden).toBe(true);

    hud.setLayout("compact");
    hud.update(STATE, STATUS, 60, false, 100);
    expect(status.hidden).toBe(true);
    expect(hud.instrumentSlot.hidden).toBe(false);
    expect(ids.map(id => [chip(container, id).value(), chip(container, id).label()])).toEqual([
      ["44.9778°N 93.2650°W", "lat, lon"],
      ["1000", "ft ASL"],
      // No label: the compass point instead.
      ["300°", "NW"],
      ["+3°", "pitch"],
    ]);
    expect([chip(container, "flightFps").value(), chip(container, "flightFps").label()]).toEqual(["60", "fps"]);
    for (const id of ids) chip(container, id).element.click();
    expect(onStatusClick).toHaveBeenCalledTimes(4);

    getAppSettings().set("interface.position.altitude", "agl");
    getAppSettings().set("interface.position.altitudeUnit", "m");
    hud.update(STATE, STATUS, 60, false, 100);
    expect([chip(container, "flightAltitude").value(), chip(container, "flightAltitude").label()]).toEqual(["205", "m AGL"]);
    hud.update(STATE, STATUS, 60, false, null);
    expect(chip(container, "flightAltitude").value()).toBe("—");

    hud.setLayout("classic");
    expect(status.hidden).toBe(false);
    expect(container.querySelector("#flightFps")!.textContent).toBe("FPS 60");
    hud.destroy();
  });

  it("names the nearest of the eight compass points", () => {
    expect([0, 22, 23, 90, 157, 180, 248, 315, 338, 359.9].map(compassPoint))
      .toEqual(["N", "N", "NE", "E", "SE", "S", "W", "NW", "N", "N"]);
  });
});
