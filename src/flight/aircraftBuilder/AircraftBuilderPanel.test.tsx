// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AircraftBuilderPanel } from "./AircraftBuilderPanel";
import { cloneTemplateAircraft } from "./builder";
import { loadWorkspaceC172TemplateBundle } from "./bundleIo";
import { DEFAULT_C172_CLONE_OPTIONS } from "./fixtures";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

function renderPanel() {
  const templateBundle = loadWorkspaceC172TemplateBundle();
  const initialProject = cloneTemplateAircraft(templateBundle, DEFAULT_C172_CLONE_OPTIONS);
  const onExport = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(<AircraftBuilderPanel initialProject={initialProject} onExport={onExport} />);
  });
  return { container, onExport };
}

function clickTab(el: HTMLElement, label: string): void {
  const tab = Array.from(el.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    .find(btn => btn.textContent?.trim() === label);
  if (!tab) throw new Error(`Missing tab "${label}"`);
  act(() => tab.click());
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("AircraftBuilderPanel visualization and authoring prototype", () => {
  it("separates geometry preview from authored aerodynamics, blocks invalid inertia, and supports export/reopen", () => {
    const { container: el, onExport } = renderPanel();

    // Starts valid on Mass & CG tab.
    expect(el.querySelector("[data-validation-status]")?.textContent).toContain("Valid");

    // Edit CG X in the Mass & CG tab and verify Geometry Preview reflects it.
    const cgXInput = el.querySelector<HTMLInputElement>('input[aria-label="Empty CG X"]')!;
    setInputValue(cgXInput, "44.5");

    // Introduce invalid inertia (negative Ixx) -> validation alert shows and blocks export.
    const ixxInput = el.querySelector<HTMLInputElement>('input[aria-label="Inertia ixx"]')!;
    setInputValue(ixxInput, "-100");
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("INVALID_INERTIA");

    clickTab(el, "Provenance & Export");
    const blockedExportBtn = Array.from(el.querySelectorAll<HTMLButtonElement>("button"))
      .find(btn => btn.textContent?.includes("Export validated aircraft mod"))!;
    expect(blockedExportBtn.disabled).toBe(true);

    // Restore valid Ixx.
    clickTab(el, "Mass & CG");
    setInputValue(el.querySelector<HTMLInputElement>('input[aria-label="Inertia ixx"]')!, "948");
    expect(el.querySelector("[data-validation-status]")?.textContent).toContain("Valid");

    // Switch to Geometry Preview tab — renders pure geometry preview with updated CG X.
    clickTab(el, "Geometry Preview");
    expect(el.querySelector('[data-preview-kind="geometry-preview"]')).not.toBeNull();
    expect(el.querySelector('[data-aero-kind="authored-aerodynamics"]')).toBeNull();
    expect(el.textContent).toContain("44.50 IN");

    // Switch to Aerodynamics tab — renders authored aero tables & curves separately.
    clickTab(el, "Aerodynamics");
    expect(el.querySelector('[data-aero-kind="authored-aerodynamics"]')).not.toBeNull();
    expect(el.querySelector('[data-preview-kind="geometry-preview"]')).toBeNull();
    expect(el.textContent).toContain("aero/coefficient/CLwbh");
    expect(el.textContent).toContain("aero/coefficient/ClDa");

    // Switch to Actuators tab.
    clickTab(el, "Actuators");
    expect(el.textContent).toContain("fcs/left-aileron-pos-rad");

    // Switch to Provenance & Export, export valid bundle, then reopen it.
    clickTab(el, "Provenance & Export");
    const exportBtn = Array.from(el.querySelectorAll<HTMLButtonElement>("button"))
      .find(btn => btn.textContent?.includes("Export validated aircraft mod"))!;
    expect(exportBtn.disabled).toBe(false);
    act(() => exportBtn.click());
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(el.querySelector("[data-builder-status]")?.textContent).toContain("Exported validated mod 0sfs/c172-trainer-aft-cg");

    const reopenBtn = Array.from(el.querySelectorAll<HTMLButtonElement>("button"))
      .find(btn => btn.textContent?.includes("Reopen last export"))!;
    expect(reopenBtn.disabled).toBe(false);
    act(() => reopenBtn.click());
    expect(el.querySelector("[data-builder-status]")?.textContent).toContain("Reopened 0sfs/c172-trainer-aft-cg");

    // Verify reopened UI still holds the edited CG X (44.5 IN).
    clickTab(el, "Mass & CG");
    expect(el.querySelector<HTMLInputElement>('input[aria-label="Empty CG X"]')!.value).toBe("44.5");
  });
});
