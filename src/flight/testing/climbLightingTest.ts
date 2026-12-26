import { mountComparisonFeedback } from "foss-earth/diagnostics";
import { createHelpTooltip } from "@g-ai/ui/controls";
import type { ParameterValue, SettingsRegistry } from "@g-ai/tabs-ui/settings";
import type { TestFeedbackSession } from "@g-ai/tabs-ui/diagnostics";
export interface ClimbLightingSkyEnvironment {
  readonly ev100: number;
  readonly meteredEv100: number;
  readonly adaptedEv100: number;
  readonly meterPolicy: string;
  readonly terrestrialReferenceHeightMeters: number;
  readonly meterGroundShare: number;
  readonly aerialPerspective: { readonly status: string; readonly reason?: string | null };
}
import type { FlightLocation } from "../location/flightLocation";

export const CLIMB_LIGHTING_PLAN_ID = "climb-lighting";

export type ClimbLightingTrialId = "exposure" | "haze";
export type MaskedSlot = "A" | "B";
export type TrialPreference = "prefer-A" | "prefer-B" | "no-difference" | "skip";

export interface VariantPolicy {
  code: "legacy" | "candidate" | "haze-off" | "haze-on";
  label: string;
  meterPolicy: "viewpoint" | "terrestrial";
  aerialPerspective: "off" | "on";
}

export interface ClimbLightingCheckpoint {
  id: string;
  label: string;
  timeLabel: string;
  date: string;
  utcHours: number;
  pausedByDefault: boolean;
  location: FlightLocation;
}

// KMSP Runway 30L threshold (Minneapolis, MN) — recognizable real runway pointing WNW toward the low Sun.
const MSP_RWY_30L_LAT = 44.8732;
const MSP_RWY_30L_LON = -93.2107;
const MSP_GROUND_M = 256;
const MSP_HEADING_DEG = 304;

const AFTERNOON_DATE = "2026-04-20";
const AFTERNOON_UTC_HOURS = (22 * 3600 + 31 * 60 + 52) / 3600;
const LOW_SUN_DATE = "2026-04-21";
const LOW_SUN_UTC_HOURS = 0.75; // 00:45 UTC
const NIGHT_DATE = "2026-04-21";
const NIGHT_UTC_HOURS = 6.0; // 06:00 UTC (moonless night)

export const CLIMB_LIGHTING_CHECKPOINTS: readonly ClimbLightingCheckpoint[] = [
  {
    id: "afternoon-runway",
    label: "Afternoon Runway",
    timeLabel: "2026-04-20 22:32 UTC",
    date: AFTERNOON_DATE,
    utcHours: AFTERNOON_UTC_HOURS,
    pausedByDefault: true,
    location: {
      latDeg: MSP_RWY_30L_LAT,
      lonDeg: MSP_RWY_30L_LON,
      altMeters: MSP_GROUND_M + 2,
      headingDeg: MSP_HEADING_DEG,
      flightPreset: {
        mode: "departure",
        headingDeg: MSP_HEADING_DEG,
        groundElevationMeters: MSP_GROUND_M,
        flightPathDeg: 0,
      },
    },
  },
  {
    id: "afternoon-300m",
    label: "Afternoon +300 m",
    timeLabel: "2026-04-20 22:32 UTC",
    date: AFTERNOON_DATE,
    utcHours: AFTERNOON_UTC_HOURS,
    pausedByDefault: true,
    location: {
      latDeg: MSP_RWY_30L_LAT,
      lonDeg: MSP_RWY_30L_LON,
      altMeters: MSP_GROUND_M + 300,
      headingDeg: MSP_HEADING_DEG,
      airspeedKts: 90,
      pitchDeg: -4,
      flightPathDeg: 0,
    },
  },
  {
    id: "afternoon-1000m",
    label: "Afternoon +1,000 m",
    timeLabel: "2026-04-20 22:32 UTC",
    date: AFTERNOON_DATE,
    utcHours: AFTERNOON_UTC_HOURS,
    pausedByDefault: true,
    location: {
      latDeg: MSP_RWY_30L_LAT,
      lonDeg: MSP_RWY_30L_LON,
      altMeters: MSP_GROUND_M + 1000,
      headingDeg: MSP_HEADING_DEG,
      airspeedKts: 100,
      pitchDeg: -8,
      flightPathDeg: 0,
    },
  },
  {
    id: "low-sun-runway",
    label: "Low Sun Runway",
    timeLabel: "2026-04-21 00:45 UTC",
    date: LOW_SUN_DATE,
    utcHours: LOW_SUN_UTC_HOURS,
    pausedByDefault: true,
    location: {
      latDeg: MSP_RWY_30L_LAT,
      lonDeg: MSP_RWY_30L_LON,
      altMeters: MSP_GROUND_M + 2,
      headingDeg: MSP_HEADING_DEG,
      flightPreset: {
        mode: "departure",
        headingDeg: MSP_HEADING_DEG,
        groundElevationMeters: MSP_GROUND_M,
        flightPathDeg: 0,
      },
    },
  },
  {
    id: "low-sun-1000m",
    label: "Low Sun +1,000 m",
    timeLabel: "2026-04-21 00:45 UTC",
    date: LOW_SUN_DATE,
    utcHours: LOW_SUN_UTC_HOURS,
    pausedByDefault: true,
    location: {
      latDeg: MSP_RWY_30L_LAT,
      lonDeg: MSP_RWY_30L_LON,
      altMeters: MSP_GROUND_M + 1000,
      headingDeg: MSP_HEADING_DEG,
      airspeedKts: 100,
      pitchDeg: -8,
      flightPathDeg: 0,
    },
  },
  {
    id: "high-oblique-5km",
    label: "High Oblique (5 km)",
    timeLabel: "2026-04-20 22:32 UTC",
    date: AFTERNOON_DATE,
    utcHours: AFTERNOON_UTC_HOURS,
    pausedByDefault: true,
    location: {
      latDeg: MSP_RWY_30L_LAT,
      lonDeg: MSP_RWY_30L_LON,
      altMeters: MSP_GROUND_M + 5000,
      headingDeg: MSP_HEADING_DEG,
      airspeedKts: 120,
      pitchDeg: -3,
      flightPathDeg: 0,
    },
  },
  {
    id: "night-approach",
    label: "Night Approach",
    timeLabel: "2026-04-21 06:00 UTC",
    date: NIGHT_DATE,
    utcHours: NIGHT_UTC_HOURS,
    pausedByDefault: true,
    location: {
      latDeg: 44.864,
      lonDeg: -93.192,
      altMeters: MSP_GROUND_M + 300,
      headingDeg: MSP_HEADING_DEG,
      airspeedKts: 85,
      pitchDeg: -3,
      flightPathDeg: -3,
    },
  },
];

const EXPOSURE_POLICIES: readonly [VariantPolicy, VariantPolicy] = [
  { code: "legacy", label: "Legacy (viewpoint EV)", meterPolicy: "viewpoint", aerialPerspective: "off" },
  { code: "candidate", label: "Candidate (terrestrial EV)", meterPolicy: "terrestrial", aerialPerspective: "off" },
];

const HAZE_POLICIES: readonly [VariantPolicy, VariantPolicy] = [
  { code: "haze-off", label: "Haze Off (candidate EV)", meterPolicy: "terrestrial", aerialPerspective: "off" },
  { code: "haze-on", label: "Haze On (candidate EV)", meterPolicy: "terrestrial", aerialPerspective: "on" },
];

export interface ClimbLightingRuntimeContext {
  getSkyEnvironment(): ClimbLightingSkyEnvironment | null;
  getPose(): {
    latDeg: number;
    lonDeg: number;
    altitudeMeters: number;
    aglMeters: number | null;
    headingDeg: number;
    pitchDeg: number;
    rollDeg: number;
    fovDeg: number | null;
    paused: boolean;
  };
  getRendererInfo(): {
    backend: string;
    mapSource: string;
    mapReady: boolean;
    renderScale: number | null;
    viewportPx: [number, number] | null;
  };
  getTimingSummary(): {
    frames: number;
    frameMeanMs: number;
    frameP95Ms: number;
    gpuMeanMs: number | null;
    gpuP95Ms: number | null;
    gpuTimed: boolean;
  } | null;
  teleportTo(location: FlightLocation): Promise<boolean> | void;
  setPaused(paused: boolean): void;
  requestRender(): void;
}

export interface ClimbLightingTestOptions {
  document: Document;
  session: TestFeedbackSession;
  downloads: Parameters<typeof mountComparisonFeedback>[0]["downloads"];
  settings: SettingsRegistry;
  runtime: ClimbLightingRuntimeContext;
  /** Optional deterministic RNG returning [0, 1) for tests; defaults to crypto.getRandomValues. */
  random?: () => number;
}

export interface ClimbLightingTestHandle {
  readonly element: HTMLElement;
  readSnapshot(includeFullMapping?: boolean): Record<string, unknown>;
  destroy(): void;
}

function defaultRandom(): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0]! / 4294967296;
  }
  return Math.random();
}

function makeRandomizedMap(pair: readonly [VariantPolicy, VariantPolicy], rng: () => number): Record<MaskedSlot, VariantPolicy> {
  return rng() < 0.5 ? { A: pair[0], B: pair[1] } : { A: pair[1], B: pair[0] };
}

function formatPreference(pref: TrialPreference): string {
  switch (pref) {
    case "prefer-A": return "Prefer A";
    case "prefer-B": return "Prefer B";
    case "no-difference": return "No visible difference";
    case "skip": return "Skipped";
  }
}

export function mountClimbLightingTest(options: ClimbLightingTestOptions): ClimbLightingTestHandle {
  const { document, session, downloads, settings, runtime } = options;
  const feedback = mountComparisonFeedback({ document, session, downloads });
  const rng = options.random ?? defaultRandom;
  const REASON = "climb-lighting A/B test session (this visit only)";

  const trialMaps: Record<ClimbLightingTrialId, Record<MaskedSlot, VariantPolicy>> = {
    exposure: makeRandomizedMap(EXPOSURE_POLICIES, rng),
    haze: makeRandomizedMap(HAZE_POLICIES, rng),
  };

  let activeTrial: ClimbLightingTrialId = "exposure";
  let activeSlot: MaskedSlot = "A";
  let activeCheckpoint: ClimbLightingCheckpoint = CLIMB_LIGHTING_CHECKPOINTS[0]!;
  const verdicts: Record<ClimbLightingTrialId, TrialPreference | null> = {
    exposure: null,
    haze: null,
  };
  let disposed = false;

  // Track every forced setting release thunk so teardown restores cleanly without touching saved user settings.
  const heldForces = new Map<string, () => void>();
  const forceSetting = (id: string, value: ParameterValue): void => {
    heldForces.get(id)?.();
    heldForces.delete(id);
    if (!settings.has(id)) return;
    heldForces.set(id, settings.force(id, value, REASON));
  };

  const applyPolicyAndTime = (): void => {
    const policy = trialMaps[activeTrial][activeSlot];
    forceSetting("sky.time.mode", "fixed");
    forceSetting("sky.time.date", activeCheckpoint.date);
    forceSetting("sky.time.utcHours", activeCheckpoint.utcHours);
    forceSetting("sky.exposure.mode", "metered");
    forceSetting("sky.exposure.meterPolicy", policy.meterPolicy);
    forceSetting("sky.atmosphere.aerialPerspective", policy.aerialPerspective);
    runtime.requestRender();
  };

  const readSnapshot = (includeFullMapping = false, eventName = "provider"): Record<string, unknown> => {
    const sky = runtime.getSkyEnvironment();
    const pose = runtime.getPose();
    const renderer = runtime.getRendererInfo();
    const timing = runtime.getTimingSummary();
    const revealedMapping: Partial<Record<ClimbLightingTrialId, { A: string; B: string }>> = {};
    for (const trial of ["exposure", "haze"] as const) {
      if (verdicts[trial] !== null || includeFullMapping) {
        revealedMapping[trial] = { A: trialMaps[trial].A.code, B: trialMaps[trial].B.code };
      }
    }
    return {
      event: eventName,
      trial: activeTrial,
      checkpointId: activeCheckpoint.id,
      checkpointTime: activeCheckpoint.timeLabel,
      activeVariant: activeSlot,
      verdicts: { ...verdicts },
      revealedMapping,
      ...(includeFullMapping ? {
        sessionMapping: {
          exposure: { A: trialMaps.exposure.A.code, B: trialMaps.exposure.B.code },
          haze: { A: trialMaps.haze.A.code, B: trialMaps.haze.B.code },
        },
      } : {}),
      lighting: sky ? {
        ev100: Number(sky.ev100.toFixed(4)),
        meteredEv100: Number(sky.meteredEv100.toFixed(4)),
        adaptedEv100: Number(sky.adaptedEv100.toFixed(4)),
        meterPolicy: sky.meterPolicy,
        terrestrialReferenceHeightMeters: sky.terrestrialReferenceHeightMeters,
        meterGroundShare: Number(sky.meterGroundShare.toFixed(4)),
        aerialPerspective: { ...sky.aerialPerspective },
      } : null,
      pose: {
        latDeg: Number(pose.latDeg.toFixed(5)),
        lonDeg: Number(pose.lonDeg.toFixed(5)),
        altitudeMeters: Number(pose.altitudeMeters.toFixed(1)),
        datum: "WGS84-MSL",
        aglMeters: pose.aglMeters === null ? null : Number(pose.aglMeters.toFixed(1)),
        headingDeg: Number(pose.headingDeg.toFixed(1)),
        pitchDeg: Number(pose.pitchDeg.toFixed(1)),
        rollDeg: Number(pose.rollDeg.toFixed(1)),
        fovDeg: pose.fovDeg === null ? null : Number(pose.fovDeg.toFixed(1)),
        paused: pose.paused,
      },
      runtime: renderer,
      timing,
    };
  };

  let pendingRecordRaf: number | null = null;
  const recordEvent = (eventName: string, waitForFrame = false): void => {
    // Only pushes to session on explicit user actions (no polling / timer).
    const win = document.defaultView;
    if (waitForFrame && win && typeof win.requestAnimationFrame === "function") {
      if (pendingRecordRaf !== null) win.cancelAnimationFrame(pendingRecordRaf);
      pendingRecordRaf = win.requestAnimationFrame(() => {
        pendingRecordRaf = null;
        if (disposed) return;
        syncUi();
        session.record("lighting", readSnapshot(false, eventName));
      });
      return;
    }
    session.record("lighting", readSnapshot(eventName === "verdict", eventName));
  };

  // Build compact native controls strictly inside the existing Test tab (zero floating overlays).
  const root = document.createElement("section");
  root.className = "foss-earth-test-feedback foss-earth-climb-lighting-test";
  root.setAttribute("aria-label", "Masked A/B lighting controls");
  root.style.cssText = "margin: 0.65rem 0; padding: 0.6rem; border: 1px solid var(--fe-border, rgba(255,255,255,0.14)); border-radius: 6px; display: flex; flex-direction: column; gap: 0.5rem;";

  const headerRow = document.createElement("div");
  headerRow.style.cssText = "display: flex; align-items: center; justify-content: space-between; gap: 0.4rem;";
  const title = document.createElement("h3");
  title.textContent = "Compare flight lighting";
  const helpContent = document.createElement("div");
  const helpText = document.createElement("p");
  helpText.className = "foss-earth-choices__note";
  helpText.textContent = "Trial 1 compares legacy vs terrestrial exposure with haze off. Trial 2 compares haze off vs on at identical candidate EV. Variant A/B order is randomized per session and stays hidden until you record a preference. Temporary overrides restore automatically when you leave this test.";
  helpContent.append(helpText);
  const helpButton = createHelpTooltip({ label: "About A/B lighting controls", content: helpContent });
  headerRow.append(title, helpButton.element);
  root.append(headerRow);
  const instructions = document.createElement("p");
  instructions.className = "foss-earth-choices__note";
  instructions.textContent = "Pick a trial and checkpoint, then switch between A and B. Record your preference or leave a note below.";
  root.append(instructions);

  const makeButton = (label: string, testId: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "foss-earth-choice foss-earth-parameter__action";
    b.textContent = label;
    b.dataset.climbLightingControl = testId;
    b.addEventListener("click", feedback.start);
    return b;
  };

  const setActiveStyle = (btn: HTMLButtonElement, active: boolean): void => {
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.dataset.active = active ? "true" : "false";
    btn.style.outline = active ? "2px solid var(--fe-accent, #5ea8ff)" : "";
  };

  // Row 1: Trial selector (both trials in one page without reload)
  const trialRow = document.createElement("div");
  trialRow.className = "foss-earth-choices";
  const btnTrial1 = makeButton("Trial 1: Exposure", "trial-exposure");
  const btnTrial2 = makeButton("Trial 2: Haze", "trial-haze");
  trialRow.append(btnTrial1, btnTrial2);
  root.append(trialRow);

  // Row 2: Masked Variant A / B + Pause/Fly toggle
  const variantRow = document.createElement("div");
  variantRow.className = "foss-earth-choices";
  const btnVarA = makeButton("Variant A", "variant-A");
  const btnVarB = makeButton("Variant B", "variant-B");
  const btnPause = makeButton("Pause / Fly", "toggle-pause");
  variantRow.append(btnVarA, btnVarB, btnPause);
  root.append(variantRow);

  // Haze tier availability notice (shown only in Trial 2 when haze is unsupported/fallback)
  const hazeNotice = document.createElement("p");
  hazeNotice.className = "foss-earth-choices__note";
  hazeNotice.hidden = true;
  root.append(hazeNotice);

  // Row 3: Repeatable checkpoints
  const cpLabel = document.createElement("div");
  cpLabel.className = "foss-earth-choices__note";
  cpLabel.textContent = "Checkpoints (Minneapolis KMSP 30L):";
  root.append(cpLabel);

  const cpRow = document.createElement("div");
  cpRow.className = "foss-earth-choices";
  cpRow.style.cssText = "flex-wrap: wrap; gap: 0.3rem;";
  const cpButtons = new Map<string, HTMLButtonElement>();
  for (const cp of CLIMB_LIGHTING_CHECKPOINTS) {
    const b = makeButton(cp.label, `cp-${cp.id}`);
    cpButtons.set(cp.id, b);
    cpRow.append(b);
  }
  root.append(cpRow);

  // Row 4: Preference verdict (reveals mapping ONLY after recorded)
  const verdictLabel = document.createElement("div");
  verdictLabel.className = "foss-earth-choices__note";
  root.append(verdictLabel);

  const verdictRow = document.createElement("div");
  verdictRow.className = "foss-earth-choices";
  const verdictButtons: Array<[TrialPreference, HTMLButtonElement]> = [
    ["prefer-A", makeButton("Prefer A", "verdict-prefer-A")],
    ["prefer-B", makeButton("Prefer B", "verdict-prefer-B")],
    ["no-difference", makeButton("No visible difference", "verdict-no-difference")],
    ["skip", makeButton("Skip", "verdict-skip")],
  ];
  for (const [, btn] of verdictButtons) verdictRow.append(btn);
  root.append(verdictRow);

  const mappingStatus = document.createElement("p");
  mappingStatus.className = "foss-earth-choices__note";
  mappingStatus.setAttribute("role", "status");
  root.append(mappingStatus, feedback.element);

  const syncUi = (): void => {
    setActiveStyle(btnTrial1, activeTrial === "exposure");
    setActiveStyle(btnTrial2, activeTrial === "haze");
    setActiveStyle(btnVarA, activeSlot === "A");
    setActiveStyle(btnVarB, activeSlot === "B");
    const paused = runtime.getPose().paused;
    btnPause.textContent = paused ? "Resume flight" : "Pause view";
    for (const [id, b] of cpButtons) setActiveStyle(b, id === activeCheckpoint.id);

    const sky = runtime.getSkyEnvironment();
    const hazeUnsupported = activeTrial === "haze" && sky?.aerialPerspective?.status === "unsupported";
    hazeNotice.hidden = !hazeUnsupported;
    if (hazeUnsupported) {
      hazeNotice.textContent = `Haze unavailable on this tier (${sky?.aerialPerspective?.reason ?? "unsupported"}). Record Skip for Trial 2.`;
    }

    const trialTitle = activeTrial === "exposure" ? "Trial 1 (Exposure)" : "Trial 2 (Haze)";
    verdictLabel.textContent = `${trialTitle} preference:`;
    const currentVerdict = verdicts[activeTrial];
    for (const [pref, btn] of verdictButtons) setActiveStyle(btn, currentVerdict === pref);

    if (currentVerdict === null) {
      mappingStatus.textContent = "Mapping hidden until preference is recorded.";
    } else {
      const m = trialMaps[activeTrial];
      mappingStatus.textContent = `Recorded: ${formatPreference(currentVerdict)} · Mapping revealed: A = ${m.A.label}, B = ${m.B.label}.`;
    }
  };

  btnTrial1.addEventListener("click", () => {
    if (disposed) return;
    activeTrial = "exposure";
    applyPolicyAndTime();
    syncUi();
    recordEvent("trial-select", true);
  });
  btnTrial2.addEventListener("click", () => {
    if (disposed) return;
    activeTrial = "haze";
    applyPolicyAndTime();
    syncUi();
    recordEvent("trial-select", true);
  });
  btnVarA.addEventListener("click", () => {
    if (disposed) return;
    activeSlot = "A";
    applyPolicyAndTime();
    syncUi();
    recordEvent("variant-select", true);
  });
  btnVarB.addEventListener("click", () => {
    if (disposed) return;
    activeSlot = "B";
    applyPolicyAndTime();
    syncUi();
    recordEvent("variant-select", true);
  });
  btnPause.addEventListener("click", () => {
    if (disposed) return;
    const nextPaused = !runtime.getPose().paused;
    runtime.setPaused(nextPaused);
    syncUi();
    recordEvent("pause-toggle");
  });

  for (const cp of CLIMB_LIGHTING_CHECKPOINTS) {
    cpButtons.get(cp.id)!.addEventListener("click", () => {
      if (disposed) return;
      activeCheckpoint = cp;
      applyPolicyAndTime();
      runtime.setPaused(cp.pausedByDefault);
      void runtime.teleportTo(cp.location);
      syncUi();
      recordEvent("checkpoint", true);
    });
  }

  for (const [pref, btn] of verdictButtons) {
    btn.addEventListener("click", () => {
      if (disposed) return;
      verdicts[activeTrial] = pref;
      syncUi();
      recordEvent("verdict");
      if (session.plan.steps.some(step => step.id === activeTrial)) {
        session.setStep(activeTrial, pref === "skip" ? "skip" : "pass", formatPreference(pref));
      }
    });
  }

  // Apply initial Trial 1 Variant A + Afternoon fixed UTC immediately (without touching saved settings).
  applyPolicyAndTime();
  syncUi();

  return {
    element: root,
    readSnapshot: (includeFullMapping = true) => readSnapshot(includeFullMapping, "provider"),
    destroy(): void {
      if (disposed) return;
      disposed = true;
      if (pendingRecordRaf !== null) {
        document.defaultView?.cancelAnimationFrame(pendingRecordRaf);
        pendingRecordRaf = null;
      }
      for (const release of heldForces.values()) release();
      heldForces.clear();
      feedback.destroy();
      helpButton.destroy();
      root.remove();
      runtime.requestRender();
    },
  };
}
