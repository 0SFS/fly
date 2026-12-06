// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WindowOverlayProps } from "foss-earth/shell";
import { createSettingsRegistry, FOSS_EARTH_PARAMETERS } from "foss-earth/settings";
import {
  computeLocalAcceleration,
  unavailableLocalAcceleration,
  UNAVAILABLE_ACCELERATION_TEXT,
  type LocalAccelerationReading,
} from "@0sfs/g-forces/localAcceleration";
import { registerFlightSettings } from "../settings/registerFlightSettings";
import {
  FlightControlPanel,
  type FlightControlPanelSnapshot,
  type FlightPanelTab,
} from "./FlightControlPanel";

// Render only the G-forces tab with its real registry sections and read-only
// local-acceleration row; shared windowing behaviour is tested in FOSS Earth.
vi.mock("foss-earth/shell", async importOriginal => {
  const actual = await importOriginal<typeof import("foss-earth/shell")>();
  return {
    ...actual,
    WindowOverlay: ({ additionalTabs = [], renderAdditionalTab }: WindowOverlayProps<FlightPanelTab>) => <>
      {additionalTabs.filter(tab => tab.id === "gforces").map(tab =>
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

function makeReading(
  nxG: number,
  nyG: number,
  nzG: number,
  rollDeg = 0,
  pitchDeg = 0,
  yawDeg = 0,
): LocalAccelerationReading {
  const sample = computeLocalAcceleration({
    nxG,
    nyG,
    nzG,
    rollRad: rollDeg * (Math.PI / 180),
    pitchRad: pitchDeg * (Math.PI / 180),
    yawRad: yawDeg * (Math.PI / 180),
    localGravityG: 1,
  });
  if (!sample) throw new Error("Expected finite local-acceleration sample");
  return { available: true, sample };
}

async function mountGForcesTab(localAcceleration?: LocalAccelerationReading | null) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const settings = createSettingsRegistry({ storage: null });
  settings.register(FOSS_EARTH_PARAMETERS);
  const parameters = registerFlightSettings(settings);

  const renderWith = async (nextReading?: LocalAccelerationReading | null) => {
    const props = {
      settings,
      parameters,
      snapshot: {
        aircraftId: "f-35b",
        lodId: "auto",
        localAcceleration: nextReading,
      } as FlightControlPanelSnapshot,
      overlayApiRef: { current: null },
    } as Parameters<typeof FlightControlPanel>[0];
    await act(async () => root.render(<FlightControlPanel {...props} />));
  };

  await renderWith(localAcceleration);
  const tab = host.querySelector('[data-flight-tab="gforces"]')!;
  const row = () => tab.querySelector<HTMLElement>("[data-local-acceleration-row]")!;
  const verticalText = () => tab.querySelector<HTMLElement>('[data-value="vertical"]')?.textContent ?? "";
  const horizontalText = () => tab.querySelector<HTMLElement>('[data-value="horizontal"]')?.textContent ?? "";
  return { tab, row, verticalText, horizontalText, rerender: renderWith };
}

describe("G-forces tab local-acceleration row", () => {
  it("renders level steady flight as +0.00 g vertical and 0.00 g horizontal, strictly read-only", async () => {
    const { tab, row, verticalText, horizontalText } = await mountGForcesTab(makeReading(0, 0, 1));

    expect(row().dataset.available).toBe("true");
    expect(verticalText()).toBe("+0.00 g");
    expect(horizontalText()).toBe("0.00 g");

    // Read-only readout group contains no interactive form controls.
    const metricsGroup = tab.querySelector('[aria-label="CG local acceleration"]')!;
    expect(metricsGroup.querySelectorAll("input, select, textarea")).toHaveLength(0);

    // Existing Pilot G / vision / pass-out sections remain intact in the G-forces tab.
    const sections = [...tab.querySelectorAll<HTMLElement>("[data-settings-section]")].map(
      el => el.dataset.settingsSection,
    );
    expect(sections).toEqual([
      "gforces/indicator",
      "gforces/pilot",
      "gforces/vision",
      "gforces/pass-out",
    ]);
  });

  it("displays signed upward and downward vertical acceleration and ~1.73 g horizontal in a 60° 2 g bank", async () => {
    const { row, verticalText, horizontalText, rerender } = await mountGForcesTab(makeReading(0, 0, 2.5));
    expect(row().dataset.available).toBe("true");
    expect(verticalText()).toBe("+1.50 g");
    expect(horizontalText()).toBe("0.00 g");

    await rerender(makeReading(0, 0, -0.25));
    expect(verticalText()).toBe("-1.25 g");
    expect(horizontalText()).toBe("0.00 g");

    // Coordinated 60° bank at 2 g normal -> 0 vertical, sqrt(3) ≈ 1.73 g horizontal.
    await rerender(makeReading(0, 0, 2, 60));
    expect(row().dataset.available).toBe("true");
    expect(verticalText()).toBe("+0.00 g");
    expect(horizontalText()).toBe("1.73 g");
  });

  it("keeps missing and unavailable data distinct from zero", async () => {
    const { row, verticalText, horizontalText, rerender } = await mountGForcesTab(undefined);
    expect(row().dataset.available).toBe("false");
    expect(row().dataset.unavailableReason).toBe("unavailable");
    expect(verticalText()).toBe(UNAVAILABLE_ACCELERATION_TEXT);
    expect(horizontalText()).toBe(UNAVAILABLE_ACCELERATION_TEXT);
    expect(verticalText()).not.toBe("+0.00 g");
    expect(horizontalText()).not.toBe("0.00 g");

    await rerender(unavailableLocalAcceleration("missing-properties", ["accelerations/Nz"]));
    expect(row().dataset.available).toBe("false");
    expect(row().dataset.unavailableReason).toBe("missing-properties");
    expect(verticalText()).toBe("—");
    expect(horizontalText()).toBe("—");

    await rerender(makeReading(0, 0, 1));
    expect(row().dataset.available).toBe("true");
    expect(row().dataset.unavailableReason).toBeUndefined();
    expect(verticalText()).toBe("+0.00 g");
    expect(horizontalText()).toBe("0.00 g");
  });
});
