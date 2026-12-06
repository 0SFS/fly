import { unregisterAircraftMod } from "@0sfs/aircraft/aircraftCatalog";
import type { AircraftId } from "@0sfs/aircraft/aircraftIds";
import { readFlightState } from "@0sfs/ground-contact/ecefBridge";
import { ModRegistry, type LoadedModRecord } from "@0sfs/mods/loader";
import { normalizeModSource, type NormalizeModSourceOptions } from "@0sfs/mods/normalizeModSource";
import type { OsfsModManifest } from "@0sfs/mods/schema";
import { uninstallAudioMod } from "@0sfs/sound/installAudioMod";
import { createJsbsimRuntime, type JsbsimRuntime } from "../jsbsim/createJsbsimRuntime";
import { unregisterFdmProfile } from "../jsbsim/fdmProfiles";
import { applyDynamicMod } from "../mods/applyDynamicMod";
import { BUNDLED_MODS } from "../mods/bundledMods";
import type { PhysicsHz } from "../physics/physicsRate";

export interface FlightSmokeScenario {
  readonly id: string;
  readonly version: string;
  readonly physicsHz: PhysicsHz;
  readonly durationSec: number;
  readonly latDeg: number;
  readonly lonDeg: number;
  readonly altFt: number;
  readonly headingDeg: number;
  readonly airspeedKts: number;
  readonly throttleNorm: number;
  /** Applied during [pulseStartSec, pulseEndSec). */
  readonly aileronPulse: {
    readonly startSec: number;
    readonly endSec: number;
    readonly cmdNorm: number;
  };
}

export interface FdmPropertySnapshot {
  readonly emptyWeightLbs: number;
  readonly totalWeightLbs: number;
  readonly cgXIn: number;
  readonly cgYIn: number;
  readonly cgZIn: number;
  readonly ixxSlugFt2: number;
  readonly iyySlugFt2: number;
  readonly izzSlugFt2: number;
  readonly wingAreaSqFt: number;
  readonly wingSpanFt: number;
  readonly chordFt: number;
  readonly simTimeSec: number;
  readonly alphaRad: number;
  readonly pitchRad: number;
  readonly rollRad: number;
  readonly pitchRateRadS: number;
  readonly rollRateRadS: number;
  readonly airspeedKts: number;
  readonly altitudeFt: number;
  readonly leftAileronPosRad: number;
  readonly elevatorPosRad: number;
}

export interface FlightSmokeTracePoint {
  readonly step: number;
  readonly simTimeSec: number;
  readonly pitchRad: number;
  readonly rollRad: number;
  readonly alphaRad: number;
  readonly pitchRateRadS: number;
  readonly rollRateRadS: number;
  readonly airspeedKts: number;
  readonly altitudeFt: number;
  readonly leftAileronPosRad: number;
}

export interface FlightSmokeResult {
  readonly aircraftId: string;
  readonly scenarioId: string;
  readonly physicsHz: PhysicsHz;
  readonly stepsExecuted: number;
  readonly initial: FdmPropertySnapshot;
  readonly final: FdmPropertySnapshot;
  readonly maxAbsRollRad: number;
  readonly maxAbsPitchRad: number;
  readonly allFinite: boolean;
  readonly trace: readonly FlightSmokeTracePoint[];
}

export interface CleanAircraftModSession {
  readonly record: LoadedModRecord;
  readonly aircraftId: AircraftId;
  readonly runtime: JsbsimRuntime;
  readFdmSnapshot(): FdmPropertySnapshot;
  dispose(): void;
}

export interface LoadCleanModSessionOptions {
  /** URL to the exported mod's `0sfs-mod.json`, e.g. `http://127.0.0.1:<port>/0sfs-mod.json`. */
  readonly manifestUrl: string;
  readonly physicsHz?: PhysicsHz;
  readonly bootstrap?: {
    readonly latDeg?: number;
    readonly lonDeg?: number;
    readonly altFt?: number;
    readonly headingDeg?: number;
    readonly airspeedKts?: number;
    readonly throttleNorm?: number;
    readonly engineRunning?: boolean;
  };
  /** Optional custom fetch implementation (defaults to global fetch). */
  readonly fetch?: typeof fetch;
}

export function readFdmPropertySnapshot(runtime: JsbsimRuntime): FdmPropertySnapshot {
  const { sdk } = runtime;
  const state = readFlightState(sdk);
  return {
    emptyWeightLbs: sdk.getPropertyValue("inertia/empty-weight-lbs"),
    totalWeightLbs: sdk.getPropertyValue("inertia/weight-lbs"),
    cgXIn: sdk.getPropertyValue("inertia/cg-x-in"),
    cgYIn: sdk.getPropertyValue("inertia/cg-y-in"),
    cgZIn: sdk.getPropertyValue("inertia/cg-z-in"),
    ixxSlugFt2: sdk.getPropertyValue("inertia/ixx-slugs_ft2"),
    iyySlugFt2: sdk.getPropertyValue("inertia/iyy-slugs_ft2"),
    izzSlugFt2: sdk.getPropertyValue("inertia/izz-slugs_ft2"),
    wingAreaSqFt: sdk.getPropertyValue("metrics/Sw-sqft"),
    wingSpanFt: sdk.getPropertyValue("metrics/bw-ft"),
    chordFt: sdk.getPropertyValue("metrics/cbarw-ft"),
    simTimeSec: sdk.getPropertyValue("simulation/sim-time-sec"),
    alphaRad: sdk.getPropertyValue("aero/alpha-rad"),
    pitchRad: state.pitchRad,
    rollRad: state.rollRad,
    pitchRateRadS: sdk.getPropertyValue("velocities/q-rad_sec"),
    rollRateRadS: sdk.getPropertyValue("velocities/p-rad_sec"),
    airspeedKts: sdk.getPropertyValue("velocities/vc-kts"),
    altitudeFt: sdk.getPropertyValue("position/h-sl-ft"),
    leftAileronPosRad: sdk.getPropertyValue("fcs/left-aileron-pos-rad"),
    elevatorPosRad: sdk.getPropertyValue("fcs/elevator-pos-rad"),
  };
}

function findModRecordById(root: LoadedModRecord, modId: string): LoadedModRecord | null {
  const stack: LoadedModRecord[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    if (current.manifest.id === modId) return current;
    stack.push(...current.dependencies);
  }
  return null;
}

/**
 * Loads an exported aircraft mod manifest into a fresh ModRegistry, applies it
 * via the existing `applyDynamicMod` path, and boots a real JSBSim WASM runtime
 * through the existing `createJsbsimRuntime` + `downloadModJsbsimFiles` path.
 *
 * Call `session.dispose()` in a `finally` block to destroy the WASM SDK and
 * unregister the temporary dynamic aircraft from the shared catalog.
 */
export async function loadAircraftModIntoCleanSession(
  options: LoadCleanModSessionOptions,
): Promise<CleanAircraftModSession> {
  const bundledRepos = new Set(BUNDLED_MODS.map(([source]) => source.toLowerCase()));
  const normalizeOptions: NormalizeModSourceOptions = { bundledRepos };
  const bundled = new Map<string, OsfsModManifest>();
  for (const [source, manifest] of BUNDLED_MODS) {
    bundled.set(normalizeModSource(source, normalizeOptions).canonicalKey, manifest);
  }

  const registry = new ModRegistry({
    ...normalizeOptions,
    bundled,
    bundledBaseUrl: "/",
    fetch: options.fetch,
    entry: "user-add",
  });

  const record = await registry.load(options.manifestUrl);
  const aircraftDef = record.manifest.aircraft?.definitions[0] as { id?: string } | undefined;
  const familyDef = record.manifest.aircraft?.family as { id?: string } | undefined;
  if (!aircraftDef?.id || !familyDef?.id) {
    throw new Error(`Loaded mod "${record.manifest.id}" does not define an aircraft and family.`);
  }
  const aircraftId = aircraftDef.id as AircraftId;
  const familyId = familyDef.id;

  applyDynamicMod(record);

  let runtime: JsbsimRuntime;
  try {
    runtime = await createJsbsimRuntime({
      aircraftId,
      physicsHz: options.physicsHz ?? 60,
      bootstrap: options.bootstrap,
      findMod: (modId: string) => {
        const found = findModRecordById(record, modId);
        if (!found?.manifest.jsbsimFiles) return null;
        return { baseUrl: found.baseUrl, files: found.manifest.jsbsimFiles };
      },
    });
  } catch (error) {
    unregisterAircraftMod(familyId, [aircraftId]);
    unregisterFdmProfile(aircraftId);
    uninstallAudioMod(record.manifest, record.source.canonicalKey);
    throw error;
  }

  let disposed = false;
  return {
    record,
    aircraftId,
    runtime,
    readFdmSnapshot: () => readFdmPropertySnapshot(runtime),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      runtime.dispose();
      unregisterAircraftMod(familyId, [aircraftId]);
      unregisterFdmProfile(aircraftId);
      uninstallAudioMod(record.manifest, record.source.canonicalKey);
    },
  };
}

/**
 * Runs a deterministic fixed-rate flight smoke test on an initialized JSBSim runtime.
 */
export function runFlightSmokeTestOnRuntime(
  runtime: JsbsimRuntime,
  aircraftId: string,
  scenario: FlightSmokeScenario,
): FlightSmokeResult {
  const totalSteps = Math.round(scenario.durationSec * scenario.physicsHz);
  const dt = 1 / scenario.physicsHz;
  const initial = readFdmPropertySnapshot(runtime);
  const trace: FlightSmokeTracePoint[] = [];
  let maxAbsRollRad = Math.abs(initial.rollRad);
  let maxAbsPitchRad = Math.abs(initial.pitchRad);
  let allFinite = Object.values(initial).every(Number.isFinite);

  for (let step = 1; step <= totalSteps; step += 1) {
    const t = step * dt;
    const aileron = t >= scenario.aileronPulse.startSec && t < scenario.aileronPulse.endSec
      ? scenario.aileronPulse.cmdNorm
      : 0;
    runtime.sdk.setPropertyValue("fcs/aileron-cmd-norm", aileron);
    runtime.sdk.setPropertyValue("fcs/elevator-cmd-norm", 0);
    runtime.sdk.setPropertyValue("fcs/rudder-cmd-norm", 0);
    runtime.sdk.setPropertyValue("fcs/throttle-cmd-norm", scenario.throttleNorm);
    const ok = runtime.sdk.run();
    if (!ok) {
      throw new Error(`JSBSim step ${step} failed for aircraft "${aircraftId}" at t=${t.toFixed(3)}s.`);
    }
    const snap = readFdmPropertySnapshot(runtime);
    maxAbsRollRad = Math.max(maxAbsRollRad, Math.abs(snap.rollRad));
    maxAbsPitchRad = Math.max(maxAbsPitchRad, Math.abs(snap.pitchRad));
    if (!Object.values(snap).every(Number.isFinite)) allFinite = false;
    // Record every 6th step (10 Hz at 60 Hz physics) plus the final step.
    if (step % 6 === 0 || step === totalSteps) {
      trace.push({
        step,
        simTimeSec: snap.simTimeSec,
        pitchRad: snap.pitchRad,
        rollRad: snap.rollRad,
        alphaRad: snap.alphaRad,
        pitchRateRadS: snap.pitchRateRadS,
        rollRateRadS: snap.rollRateRadS,
        airspeedKts: snap.airspeedKts,
        altitudeFt: snap.altitudeFt,
        leftAileronPosRad: snap.leftAileronPosRad,
      });
    }
  }

  const final = readFdmPropertySnapshot(runtime);
  return {
    aircraftId,
    scenarioId: scenario.id,
    physicsHz: scenario.physicsHz,
    stepsExecuted: totalSteps,
    initial,
    final,
    maxAbsRollRad,
    maxAbsPitchRad,
    allFinite,
    trace,
  };
}
