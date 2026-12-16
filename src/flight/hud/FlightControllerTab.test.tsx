// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { flightLog } from "@0sfs/logging/flightLog";
import { hasModDiagnostics, ModMonitor } from "../mods/modHealth";
import { FlightControllerTab } from "./FlightControllerTab";

it("shows live faults even without sliders and removes them after recovery", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(flightLog, "error").mockImplementation(() => {});
  vi.spyOn(flightLog, "info").mockImplementation(() => {});
  const monitor = new ModMonitor(
    "sample",
    new Set(["cessna-172"]),
    {
      maskProperty: "mask",
      faults: [
        {
          bit: 0,
          severity: "error",
          code: "BAD_READING",
          message: "Sensor offline",
          details: ["sensor/reading"],
          assertMs: 0,
          clearMs: 0,
        },
      ],
    },
    ["mask", "sensor/reading"],
  );
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    monitor.reset();
    expect(hasModDiagnostics("cessna-172")).toBe(true);
    await act(() => root.render(<FlightControllerTab aircraftId="cessna-172" />));
    expect(element.textContent).toContain("No active module faults");
    await act(() => monitor.tick([1, -12], 0, 0.01, "cessna-172"));
    expect(element.querySelector('[role="alert"]')?.textContent).toContain("Sensor offline");
    expect(element.querySelector("dd")?.textContent).toBe("-12");
    await act(() => monitor.tick([1, 17], 0.25, 0.01, "cessna-172"));
    expect(element.querySelector("dd")?.textContent).toBe("17");
    await act(() => monitor.tick([0, 3], 0.26, 0.01, "cessna-172"));
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(hasModDiagnostics("cessna-172")).toBe(true);
  } finally {
    await act(() => root.unmount());
    monitor.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
