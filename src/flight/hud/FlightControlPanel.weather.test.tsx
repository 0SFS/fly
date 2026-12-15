// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WindowOverlayProps } from "foss-earth/shell";
import { createSettingsRegistry, FOSS_EARTH_PARAMETERS } from "foss-earth/settings";
import type { WeatherStatus } from "@foss-earth/weather";
import { registerFlightSettings } from "../settings/registerFlightSettings";
import type { FlightWeatherPanelState } from "../weather/flightWeather";
import { FlightControlPanel, type FlightControlPanelSnapshot, type FlightPanelTab } from "./FlightControlPanel";

// Only the Weather tab is drawn; the shared workspace is covered in FOSS Earth.
vi.mock("foss-earth/shell", async importOriginal => {
  const actual = await importOriginal<typeof import("foss-earth/shell")>();
  return {
    ...actual,
    WindowOverlay: ({ additionalTabs = [], renderAdditionalTab }: WindowOverlayProps<FlightPanelTab>) => <>
      {additionalTabs.filter(tab => tab.id === "weather").map(tab =>
        <section key={tab.id} data-flight-tab={tab.id}>{renderAdditionalTab?.(tab.id)}</section>)}
    </>,
  };
});

const roots: Root[] = [];
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => {
  await act(async () => { for (const root of roots.splice(0)) root.unmount(); });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const READY: WeatherStatus = {
  state: "ready", cell: { latDeg: 45, lonDeg: -93.25 }, updatedAtMs: Date.UTC(2026, 11, 6, 21, 14),
  dataTimeMs: Date.UTC(2026, 11, 6, 21, 15), message: null, requests: 1, countedCalls: 5.4, bytes: 3_750,
};

/** The flight's weather as the tab sees it: its state, replaced whole, and its subscribers told. */
function fakeWeather(initial: FlightWeatherPanelState) {
  const listeners = new Set<() => void>();
  const weather = {
    panelState: initial,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    allow: vi.fn(),
    listeners,
    replace(next: FlightWeatherPanelState) {
      weather.panelState = next;
      for (const listener of listeners) listener();
    },
  };
  return weather;
}

async function mount(state?: FlightWeatherPanelState) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const settings = createSettingsRegistry({ storage: null });
  settings.register(FOSS_EARTH_PARAMETERS);
  const parameters = registerFlightSettings(settings);
  const onWeatherChange = vi.fn();
  const weather = state ? fakeWeather(state) : undefined;
  const props = {
    settings, parameters, onWeatherChange, weather,
    initialWeather: { windDirectionDeg: 270, windSpeedKts: 12 },
    snapshot: { aircraftId: "cessna-172", lodId: "auto" } as FlightControlPanelSnapshot,
    overlayApiRef: { current: null },
  } as Parameters<typeof FlightControlPanel>[0];
  // The settings and the owner's panel state agree, as they do in the app.
  await act(async () => {
    settings.set("weather.mode", state?.mode ?? "manual");
    root.render(<FlightControlPanel {...props} />);
  });
  /** The weather changes while the panel's snapshot does not. */
  const change = async (next: FlightWeatherPanelState) => {
    await act(async () => {
      settings.set("weather.mode", next.mode);
      weather!.replace(next);
    });
  };
  const tab = host.querySelector<HTMLElement>('[data-flight-tab="weather"]')!;
  return { tab, settings, change, weather, root, onWeatherChange };
}

const sections = (tab: HTMLElement) =>
  [...tab.querySelectorAll<HTMLElement>("[data-settings-section]")].map(section => section.dataset.settingsSection);

describe("the Weather tab", () => {
  it("is Manual by default: the source choice, the hand-set wind and smooth air, with nothing to allow", async () => {
    const { tab, settings, onWeatherChange } = await mount();
    expect(sections(tab)).toEqual(["weather/data", "weather/turbulence", "weather/effects"]);
    expect(settings.get("weather.mode")).toBe("manual");
    // Every effect is offered, and off.
    for (const id of ["weather.snow", "weather.fog"]) {
      expect(tab.querySelector(`[data-parameter="${id}"]`)).not.toBeNull();
      expect(settings.get(id)).toBe(false);
    }
    expect(tab.querySelector('[data-parameter="weather.mode"]')).not.toBeNull();
    // A date's day shows only once A date is chosen.
    expect(tab.querySelector('[data-parameter="weather.date"]')).toBeNull();
    expect(tab.querySelector('[data-parameter="weather.manual.turbulence"]')).not.toBeNull();
    expect(settings.get("weather.manual.turbulence")).toBe("off");
    expect(settings.get("weather.turbulence")).toBe(false);
    expect(tab.querySelector(".foss-earth-weather-data")).toBeNull();
    const speed = tab.querySelector<HTMLInputElement>('[data-search-target="weather.wind-speed"] input[type="range"]')!;
    expect(speed.value).toBe("12");
    await act(async () => {
      // Through the native setter, so React sees the change.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(speed, "20");
      speed.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onWeatherChange).toHaveBeenLastCalledWith({ windDirectionDeg: 270, windSpeedKts: 20 });
  });

  it("asks before Live sends anything, hiding Manual's wind, and reports the pilot's answer", async () => {
    const { tab, weather } = await mount({ mode: "live", consent: false, status: { ...READY, state: "needs-consent", cell: null }, credits: [] });
    expect(tab.querySelector('[data-search-target="weather.wind-speed"]')).toBeNull();
    expect(tab.querySelector('[data-parameter="weather.manual.turbulence"]')).toBeNull();
    expect(tab.querySelector('[data-parameter="weather.turbulence"]')).not.toBeNull();
    const notice = tab.querySelector<HTMLElement>(".foss-earth-weather-data")!;
    expect(notice.textContent).toMatch(/Open-Meteo/);
    await act(async () => notice.querySelector("button")!.click());
    expect(weather!.allow).toHaveBeenCalledOnce();
  });

  it("follows the weather as it changes, without a new snapshot, and shows Manual's wind again on the way back", async () => {
    const { tab, change, weather, root } = await mount({ mode: "live", consent: true, status: { ...READY, state: "loading", cell: null }, credits: [] });
    expect(weather!.listeners.size).toBe(1);
    await change({ mode: "live", consent: true, status: READY, credits: ["open-meteo"] });
    expect(tab.querySelector(".foss-earth-weather-data [role=status]")!.textContent).toBe("Forecast for 45.00° N, 93.25° W, updated 21:14 UTC.");
    expect(tab.querySelector(".foss-earth-weather-data__credits")!.textContent).toMatch(/Open-Meteo\.com/);
    await change({ mode: "manual", consent: true, status: null, credits: [] });
    expect(tab.querySelector(".foss-earth-weather-data")).toBeNull();
    expect(tab.querySelector<HTMLInputElement>('[data-search-target="weather.wind-speed"] input')!.value).toBe("12");
    // The panel leaves with its subscription.
    roots.splice(roots.indexOf(root), 1);
    await act(async () => root.unmount());
    expect(weather!.listeners.size).toBe(0);
  });
});
