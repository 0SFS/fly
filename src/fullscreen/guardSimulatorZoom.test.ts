// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { guardSimulatorZoom } from "./guardSimulatorZoom";

let dispose: () => void;

function setup(scale = 1, finePointer = true) {
  const viewport = Object.assign(new EventTarget(), { scale, offsetLeft: 0, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: finePointer && query === "(pointer: fine)" }));
  dispose = guardSimulatorZoom(window);
  return viewport;
}

function wheel(ctrlKey: boolean): WheelEvent {
  const event = new WheelEvent("wheel", { ctrlKey, deltaY: -10, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
}

afterEach(() => {
  dispose();
  vi.unstubAllGlobals();
});

describe("simulator trackpad zoom", () => {
  it("gives HUD forwarding the first chance at a pinch, then cancels unclaimed zoom only", () => {
    setup();
    const forwarded = vi.fn();
    document.addEventListener("wheel", event => {
      if (!event.defaultPrevented) forwarded(event.deltaY);
    }, { once: true });
    expect(wheel(true).defaultPrevented).toBe(true);
    expect(forwarded).toHaveBeenCalledExactlyOnceWith(-10);
    expect(wheel(false).defaultPrevented).toBe(false);
    dispose();
    expect(wheel(true).defaultPrevented).toBe(false);
  });

  it("recovers a pinch even if the browser zoomed and panned without a wheel event", () => {
    const viewport = setup();
    const { style, classList } = document.body;
    expect(classList.contains("sim-pinch-zoomed")).toBe(false);
    Object.assign(viewport, { scale: 2, offsetLeft: 215, offsetTop: 120 });
    viewport.dispatchEvent(new Event("resize"));
    expect(classList.contains("sim-pinch-zoomed")).toBe(true);
    expect(style.getPropertyValue("--sim-pinch-scale")).toBe("2");
    expect(style.getPropertyValue("--sim-pinch-x")).toBe("215px");
    expect(style.getPropertyValue("--sim-pinch-y")).toBe("120px");

    viewport.offsetLeft = 35.5;
    viewport.dispatchEvent(new Event("scroll"));
    expect(style.getPropertyValue("--sim-pinch-x")).toBe("35.5px");
    viewport.scale = 1;
    viewport.dispatchEvent(new Event("resize"));
    expect(classList.contains("sim-pinch-zoomed")).toBe(false);
    for (const key of ["x", "y", "scale"]) expect(style.getPropertyValue(`--sim-pinch-${key}`)).toBe("");
  });

  it("fits an already zoomed page immediately and releases it if startup fails", () => {
    const viewport = setup(1.25);
    expect(document.body.style.getPropertyValue("--sim-pinch-scale")).toBe("1.25");
    dispose();
    viewport.dispatchEvent(new Event("scroll"));
    viewport.dispatchEvent(new Event("resize"));
    expect(document.body.classList.contains("sim-pinch-zoomed")).toBe(false);
  });

  it("leaves touch-first browsers alone", () => {
    setup(2, false);
    expect(document.body.classList.contains("sim-pinch-zoomed")).toBe(false);
    expect(wheel(true).defaultPrevented).toBe(false);
  });
});
