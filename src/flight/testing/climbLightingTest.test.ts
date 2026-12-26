// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestFeedbackSession } from "@g-ai/tabs-ui/diagnostics";
import type { SettingsRegistry } from "@g-ai/tabs-ui/settings";
import type { SkyEnvironment } from "@foss-earth/sky/babylon";
import {
  CLIMB_LIGHTING_PLAN_ID,
  mountClimbLightingTest,
  type ClimbLightingRuntimeContext,
} from "./climbLightingTest";

function makeFakeSettings(initial: Record<string, unknown>) {
  const saved = new Map<string, unknown>(Object.entries(initial));
  const forced = new Map<string, unknown>();
  const forceCalls: Array<{ id: string; value: unknown; reason: string }> = [];
  const registry = {
    has: (id: string) => saved.has(id),
    get: (id: string) => (forced.has(id) ? forced.get(id) : saved.get(id)),
    set: (id: string, value: unknown) => { saved.set(id, value); },
    force: (id: string, value: unknown, reason: string) => {
      forceCalls.push({ id, value, reason });
      forced.set(id, value);
      return () => { forced.delete(id); };
    },
  } as unknown as SettingsRegistry;
  return { registry, saved, forced, forceCalls };
}

function makeFakeSky(overrides: Partial<SkyEnvironment> = {}): SkyEnvironment {
  return {
    ev100: 14.32,
    meteredEv100: 14.32,
    adaptedEv100: 14.32,
    meterPolicy: "terrestrial",
    terrestrialReferenceHeightMeters: 0,
    meterGroundShare: 0.5,
    aerialPerspective: {
      mode: "off",
      status: "off",
      tier: "phase-factored-lut",
      reason: "disabled",
    },
    ...overrides,
  } as unknown as SkyEnvironment;
}

function makeRuntime(skyRef: { current: SkyEnvironment | null }) {
  let paused = false;
  const teleports: unknown[] = [];
  let renderCount = 0;
  const runtime: ClimbLightingRuntimeContext = {
    getSkyEnvironment: () => skyRef.current,
    getPose: () => ({
      latDeg: 44.8732,
      lonDeg: -93.2107,
      altitudeMeters: 1256,
      aglMeters: 1000,
      headingDeg: 304,
      pitchDeg: -8,
      rollDeg: 0,
      fovDeg: 60,
      paused,
    }),
    getRendererInfo: () => ({
      backend: "webgpu",
      mapSource: "raster:osm",
      mapReady: true,
      renderScale: 1,
      viewportPx: [1280, 720],
    }),
    getTimingSummary: () => ({
      frames: 120,
      frameMeanMs: 16.6,
      frameP95Ms: 16.9,
      gpuMeanMs: 0.9,
      gpuP95Ms: 1.08,
      gpuTimed: true,
    }),
    teleportTo: (location) => { teleports.push(location); return Promise.resolve(true); },
    setPaused: (next) => { paused = next; },
    requestRender: () => { renderCount += 1; },
  };
  return { runtime, teleports, getPaused: () => paused, getRenderCount: () => renderCount };
}

function makeSession() {
  return createTestFeedbackSession({
    plan: {
      version: 1,
      id: CLIMB_LIGHTING_PLAN_ID,
      title: "Climb lighting A/B",
      sources: ["lighting"],
      steps: [{ id: "exposure", text: "Compare exposure" }, { id: "haze", text: "Compare haze" }],
    },
    page: "https://localhost:7470/fly/test/climb-lighting",
    now: () => new Date("2026-04-20T22:32:00.000Z"),
    providers: {},
  });
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("mountClimbLightingTest", () => {
  it("masks A/B until preference is recorded, isolates exposure vs haze, and restores forced settings on destroy", async () => {
    const { registry, saved, forced } = makeFakeSettings({
      "sky.time.mode": "now",
      "sky.time.date": "2026-01-01",
      "sky.time.utcHours": 12,
      "sky.exposure.mode": "fixed",
      "sky.exposure.meterPolicy": "terrestrial",
      "sky.atmosphere.aerialPerspective": "on",
    });
    const skyRef = { current: makeFakeSky() };
    const { runtime, teleports } = makeRuntime(skyRef);
    const session = makeSession();

    // Deterministic RNG: exposure -> [candidate, legacy] (rng=0.8), haze -> [haze-off, haze-on] (rng=0.2)
    const picks = [0.8, 0.2];
    const handle = mountClimbLightingTest({
      document,
      session,
      downloads: { create: () => "blob:feedback", revoke: () => {} },
      settings: registry,
      runtime,
      random: () => picks.shift() ?? 0.5,
    });

    document.body.append(handle.element);
    expect(session.running).toBe(false);

    // Initial Trial 1 Variant A applies candidate (terrestrial) with haze forced OFF.
    expect(forced.get("sky.exposure.mode")).toBe("metered");
    expect(forced.get("sky.exposure.meterPolicy")).toBe("terrestrial");
    expect(forced.get("sky.atmosphere.aerialPerspective")).toBe("off");
    expect(forced.get("sky.time.mode")).toBe("fixed");

    // Mapping is hidden in UI before verdict.
    const status = handle.element.querySelector<HTMLElement>('[role="status"]')!;
    expect(status.textContent).toContain("Mapping hidden");

    // Switching to Variant B flips meterPolicy to viewpoint while keeping haze OFF.
    const btnB = handle.element.querySelector<HTMLButtonElement>('[data-climb-lighting-control="variant-B"]')!;
    btnB.click();
    expect(session.running).toBe(true);
    expect(forced.get("sky.exposure.meterPolicy")).toBe("viewpoint");
    expect(forced.get("sky.atmosphere.aerialPerspective")).toBe("off");

    // Clicking a checkpoint teleports, updates UTC, pauses, and records a lighting event.
    const cpLowSun = handle.element.querySelector<HTMLButtonElement>('[data-climb-lighting-control="cp-low-sun-1000m"]')!;
    cpLowSun.click();
    expect(teleports).toHaveLength(1);
    expect(forced.get("sky.time.date")).toBe("2026-04-21");
    expect(forced.get("sky.time.utcHours")).toBe(0.75);

    // Recording preference reveals Trial 1 mapping.
    const btnPrefA = handle.element.querySelector<HTMLButtonElement>('[data-climb-lighting-control="verdict-prefer-A"]')!;
    btnPrefA.click();
    expect(status.textContent).toContain("Mapping revealed");
    expect(status.textContent).toContain("A = Candidate (terrestrial EV)");
    expect(status.textContent).toContain("B = Legacy (viewpoint EV)");

    // Switch to Trial 2 (Haze) in the same page: both A and B hold meterPolicy === "terrestrial".
    const btnTrial2 = handle.element.querySelector<HTMLButtonElement>('[data-climb-lighting-control="trial-haze"]')!;
    btnTrial2.click();
    expect(status.textContent).toContain("Mapping hidden"); // Trial 2 not judged yet
    expect(forced.get("sky.exposure.meterPolicy")).toBe("terrestrial");
    // Slot is still B -> haze-on
    expect(forced.get("sky.atmosphere.aerialPerspective")).toBe("on");

    const btnA = handle.element.querySelector<HTMLButtonElement>('[data-climb-lighting-control="variant-A"]')!;
    btnA.click();
    expect(forced.get("sky.exposure.meterPolicy")).toBe("terrestrial");
    expect(forced.get("sky.atmosphere.aerialPerspective")).toBe("off");

    // Record "No visible difference" for Trial 2.
    const btnNoDiff = handle.element.querySelector<HTMLButtonElement>('[data-climb-lighting-control="verdict-no-difference"]')!;
    btnNoDiff.click();
    expect(status.textContent).toContain("No visible difference");
    expect(status.textContent).toContain("A = Haze Off");
    expect(status.textContent).toContain("B = Haze On");

    // Provider snapshot includes full session mapping and both verdicts.
    const snap = handle.readSnapshot(true);
    expect(snap.verdicts).toEqual({ exposure: "prefer-A", haze: "no-difference" });
    expect(snap.sessionMapping).toEqual({
      exposure: { A: "candidate", B: "legacy" },
      haze: { A: "haze-off", B: "haze-on" },
    });

    // Wait one animation frame for frame-synced lighting event capture.
    await new Promise(resolve => setTimeout(resolve, 35));
    // Event-sampled session captured lighting events without timers.
    const bundle = await session.finish();
    const lightingEvents = bundle.samples.filter(s => s.source === "lighting" && s.reason === "event");
    expect(lightingEvents.length).toBeGreaterThanOrEqual(3);

    // Teardown releases ALL forced overrides without touching saved user settings.
    handle.destroy();
    expect(forced.size).toBe(0);
    expect(saved.get("sky.time.mode")).toBe("now");
    expect(saved.get("sky.exposure.mode")).toBe("fixed");
    expect(saved.get("sky.atmosphere.aerialPerspective")).toBe("on");
    expect(handle.element.isConnected).toBe(false);
  });

  it("exports the selected variant and a note from the same panel without a Start button", async () => {
    const { runtime } = makeRuntime({ current: makeFakeSky() });
    const session = makeSession();
    const create = vi.fn((_blob: Blob) => "blob:feedback");
    const revoke = vi.fn();
    const handle = mountClimbLightingTest({
      document, session, settings: makeFakeSettings({}).registry, runtime,
      downloads: { create, revoke }, random: () => 0.1,
    });
    document.body.append(handle.element);
    handle.element.querySelector("a")!.addEventListener("click", event => event.preventDefault());
    const note = handle.element.querySelector("textarea")!;
    expect(note.disabled).toBe(false);
    expect(note.readOnly).toBe(false);

    const choose = (id: string) => handle.element.querySelector<HTMLButtonElement>(`[data-climb-lighting-control="${id}"]`)!.click();
    choose("trial-haze");
    choose("variant-B");
    choose("verdict-prefer-B");
    note.value = "The horizon had much more depth.";
    const exportButton = [...handle.element.querySelectorAll("button")].find(button => button.textContent === "Download feedback")!;
    exportButton.click();
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    const file = create.mock.calls[0]?.[0] as Blob;
    const bundle = JSON.parse(await file.text());
    expect(bundle.startedAt).toBeTruthy();
    expect(bundle.notes[0].text).toBe("The horizon had much more depth.");
    expect(bundle.steps.find((step: { id: string }) => step.id === "haze")).toMatchObject({ outcome: "pass", notes: "Prefer B" });
    expect(bundle.samples).toContainEqual(expect.objectContaining({
      source: "lighting",
      value: expect.objectContaining({ sessionMapping: expect.objectContaining({ haze: { A: "haze-off", B: "haze-on" } }) }),
    }));
    handle.destroy();
    expect(revoke).toHaveBeenCalledWith("blob:feedback");
    session.dispose();
  });

  it("shows Skip notice in Trial 2 when aerial perspective is unsupported on the device tier", () => {
    const { registry } = makeFakeSettings({
      "sky.time.mode": "fixed",
      "sky.time.date": "2026-04-20",
      "sky.time.utcHours": 22.5,
      "sky.exposure.mode": "metered",
      "sky.exposure.meterPolicy": "terrestrial",
      "sky.atmosphere.aerialPerspective": "off",
    });
    const skyRef = {
      current: makeFakeSky({
        aerialPerspective: {
          mode: "on",
          status: "unsupported",
          tier: "none",
          reason: "webgl1",
        },
      }),
    };
    const { runtime } = makeRuntime(skyRef);
    const session = makeSession();
    const handle = mountClimbLightingTest({
      document,
      session,
      downloads: { create: () => "blob:feedback", revoke: () => {} },
      settings: registry,
      runtime,
      random: () => 0.1,
    });

    const btnTrial2 = handle.element.querySelector<HTMLButtonElement>('[data-climb-lighting-control="trial-haze"]')!;
    btnTrial2.click();
    expect(handle.element.textContent).toContain("Haze unavailable on this tier (webgl1). Record Skip for Trial 2.");

    const btnSkip = handle.element.querySelector<HTMLButtonElement>('[data-climb-lighting-control="verdict-skip"]')!;
    btnSkip.click();
    expect(handle.readSnapshot(true).verdicts).toEqual({ exposure: null, haze: "skip" });

    handle.destroy();
  });
});
