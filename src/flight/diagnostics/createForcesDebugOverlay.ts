import type { JSBSimSdk } from "@felipegalind0/jsbsim";
import type { Mesh, Scene, TransformNode } from "@babylonjs/core";
import { createVectorDebugDrawing, type VectorDebugDrawingSettings } from "foss-earth/diagnosticDrawing";
import { createCanvasTextureDevicePorts } from "@foss-earth/renderer/babylon";
import {
  bodyForceToDisplay, createAircraftForceReader, type AircraftForcesSnapshot, type ControlSurfaceTerms,
  type ExternalForceTerms,
} from "@0sfs/aircraft/aircraftForces";

export interface ForcesDebugSettings {
  enabled: boolean;
  /** Bounding-box diagonal of the loaded airframe, without the placeholder or diagnostics. */
  modelSpanMeters?: number;
  arrowScale?: number;
  newtonsPerMeter: number;
  maxArrowMeters: number;
  labels: boolean;
  labelRefreshHz: number;
  /** Multiplier of the aircraft-relative billboard size derived from its model bounds. */
  labelScale?: number;
  controlSurfaces: boolean;
  newtonMetersPerDegree: number;
  arcRadiusMeters: number;
  maxArcDegrees: number;
}

export interface ForcesDebugOptions {
  settings: ForcesDebugSettings;
  engineLabels?: Readonly<Record<number, string>>;
  /** The aircraft's declared control-surface terms, read only while their setting is on. */
  controlSurfaces?: readonly ControlSurfaceTerms[];
  /** The aircraft's declared external forces, such as engine outlets applied outside the engine. */
  externalForces?: readonly ExternalForceTerms[];
  /** Aircraft-specific observations, in body N/N·m and display-axis anchors. */
  adaptSnapshot?(sdk: JSBSimSdk, native: AircraftForcesSnapshot): AircraftForcesSnapshot;
  requestRender?(): void;
  onUnavailable?(message: string): void;
  /** Production waits for all glyphs and optional labels through FOSS Earth's readiness helper. */
  whenReady?(meshes: readonly Mesh[], signal: AbortSignal): Promise<void>;
}

export function formatForceMagnitude(magnitude: number, shape: "arrow" | "arc"): string {
  const [factor, prefix] = magnitude >= 1000 ? [0.001, "k"] as const
    : magnitude > 0 && magnitude < 0.1 ? [1000, "m"] as const : [1, ""] as const;
  const value = magnitude * factor;
  const digits = value > 0 && value < 0.01 ? "<0.01" : value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2);
  return `${digits} ${prefix}${shape === "arc" ? "N·m" : "N"}`;
}

/** 0sfs owns native force observations/frames; FOSS Earth owns reusable glyphs/labels. */
export function createForcesDebugOverlay(scene: Scene, parent: TransformNode, sdk: JSBSimSdk, options: ForcesDebugOptions) {
  let settings = options.settings;
  let reader: ReturnType<typeof createAircraftForceReader> | null = null;
  let drawing: ReturnType<typeof createVectorDebugDrawing> | null = null;
  let snapshot: AircraftForcesSnapshot | null = null;
  let disposed = false;
  const warnings = new Set<string>();
  const drawingSettings = (): VectorDebugDrawingSettings => {
    const span = settings.modelSpanMeters;
    const arrowScale = settings.arrowScale ?? 1;
    const small = span !== undefined && span > 0 && span < 1.5;
    return {
      enabled: settings.enabled, labels: settings.labels, labelRefreshHz: settings.labelRefreshHz,
      labelScale: (settings.labelScale ?? 1) * (span ? Math.min(1, span * 0.4 / 3.5) : 1),
      // Small forces share an anchor near the centre of the aircraft. Give
      // their labels a fixed column beside the airframe, even when hovering.
      labelColumnOffsetMeters: small ? span * 0.42 : undefined,
      strokeScale: (span ? Math.min(1, span / 5) : 1) * Math.sqrt(arrowScale),
      valuePerMeter: settings.newtonsPerMeter / arrowScale, maxArrowMeters: settings.maxArrowMeters,
      arcs: { valuePerDegree: settings.newtonMetersPerDegree, radiusMeters: settings.arcRadiusMeters * arrowScale,
        maxSweepDegrees: settings.maxArcDegrees },
    };
  };
  const warn = (message: string): void => {
    if (warnings.has(message)) return;
    warnings.add(message);
    options.onUnavailable?.(message);
  };
  const stop = (): void => {
    drawing?.dispose(); drawing = null;
    reader?.dispose(); reader = null;
    snapshot = null;
  };
  function update(withinScheduledFrame = false): void {
    if (disposed || !settings.enabled) return;
    reader ??= createAircraftForceReader(sdk, options.engineLabels, settings.controlSurfaces ? options.controlSurfaces : [],
      options.externalForces);
    const native = reader.read();
    snapshot = options.adaptSnapshot?.(sdk, native) ?? native;
    if (snapshot.unavailable.length) warn(`Force observations unavailable: ${snapshot.unavailable.join(", ")}`);
    drawing ??= createVectorDebugDrawing(scene, parent, {
      settings: drawingSettings(), valueDisplayScale: 1, valueUnit: "N", arcValueUnit: "N·m", formatValue: formatForceMagnitude,
      requestRender: options.requestRender, onError: warn, whenReady: options.whenReady,
      // The labels' canvases. FOSS Earth now asks the host for them; the old
      // drawing let Babylon make each one.
      textureDevice: createCanvasTextureDevicePorts({
        scene,
        createCanvas: (width, height) => Object.assign(document.createElement("canvas"), { width, height }),
        transfer: (_bytes, _label, submit) => submit(),
      }),
    });
    drawing.update([
      ...snapshot.forces.map(force => ({
        id: force.id, label: force.label, color: force.color,
        vector: bodyForceToDisplay(force.bodyNewtons), anchor: force.anchorMeters,
      })),
      ...snapshot.moments.map(moment => ({
        id: moment.id, label: moment.label, color: moment.color, shape: "arc" as const,
        vector: bodyForceToDisplay(moment.bodyNewtonMeters), anchor: moment.anchorMeters,
      })),
    ], snapshot.simulationTimeSeconds, withinScheduledFrame);
  }
  if (settings.enabled) update();
  return {
    get ready(): Promise<void> { return drawing?.ready ?? Promise.resolve(); },
    update,
    getSnapshot(): AircraftForcesSnapshot | null { return snapshot; },
    setSettings(next: ForcesDebugSettings): void {
      if (disposed) return;
      const surfacesChanged = next.controlSurfaces !== settings.controlSurfaces;
      settings = next;
      if (!settings.enabled) { stop(); return; }
      // The reader's native batch names its terms, so a changed set needs a new one.
      if (surfacesChanged) { reader?.dispose(); reader = null; }
      drawing?.setSettings(drawingSettings());
      update();
    },
    dispose(): void { if (!disposed) { disposed = true; stop(); } },
  };
}
