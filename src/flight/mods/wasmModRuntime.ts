import { validateWasmDiagnostics } from "@0sfs/mods/schema";
import { flightLog } from "@0sfs/logging/flightLog";
import { ModMonitor } from "./modHealth.ts";
import { createWasmModRunner, type WasmModRunner } from "@0sfs/mods/wasmRunner";
import type { LoadedModRecord, ModWasmEntry, ModWasmParameter } from "@0sfs/mods";
import type { JSBSimSdk, PropertyBatch } from "@felipegalind0/jsbsim";

export interface FlightControllerParameterEntry extends ModWasmParameter {
  readonly modId: string;
  readonly value: number;
}

interface RegisteredWasmMod {
  monitor: ModMonitor;
  gearIndex: number;
  lastAircraft?: string;
  writeFailed: boolean;

  readonly modId: string;
  readonly usesCamera: boolean;
  /** When non-null, steps only while one of these aircraft IDs is active. */
  readonly aircraftIds: ReadonlySet<string> | null;
  readonly wasmUrl: string;
  readonly spec: ModWasmEntry;
  /** Only the validated program can be shared by aircraft. Guest state belongs to this entry. */
  program?: Uint8Array;
  readonly readProperties: readonly string[];
  readonly writeProperties: readonly string[];
  readonly parameters: readonly ModWasmParameter[];
  readonly parameterValues: Map<string, number>;
  parametersDirty: boolean;
  runner: WasmModRunner | null;
  loading: Promise<void> | null;
  error: string | null;
  /** Latched guest runtime fault, separate from load errors so the sim can contain it. */
  fault: string | null;
  disposed: boolean;
  boundSdk: JSBSimSdk | null;
  readBatch: PropertyBatch | null;
  writeBatch: PropertyBatch | null;
  readValues: Float64Array;
  writeValues: Float64Array;
  lastSimTime: number | null;
}

export interface WasmModStepContext {
  readonly cameraHeadingRad?: number;
  readonly cameraHeadingValid?: boolean;
  readonly gearCommandSequence?: number;
  readonly syncGear?: (down: boolean) => void;
  readonly dtSeconds: number;
  readonly sdk: JSBSimSdk;
  readonly aircraftId: string;
  readonly terrainMeters: number | null;
  /** Handle a controller fault at the aircraft boundary; `true` keeps the world step running. */
  readonly onFault?: (modId: string, message: string) => boolean;
}

const registered = new Map<string, RegisteredWasmMod>();
const paramListeners = new Set<() => void>();
let paramVersion = 0;
const cachedSnapshots = new Map<string, { version: number; entries: readonly FlightControllerParameterEntry[] }>();

function notifyParameterChange(): void {
  paramVersion += 1;
  cachedSnapshots.clear();
  for (const listener of paramListeners) listener();
}

function clampParameterValue(spec: ModWasmParameter, value: number): number {
  if (!Number.isFinite(value)) return spec.default;
  return Math.min(spec.max, Math.max(spec.min, spec.min + Math.round((value - spec.min) / spec.step) * spec.step));
}

function applyEntryParametersToSdk(entry: RegisteredWasmMod, sdk: JSBSimSdk): void {
  if (entry.parameters.length === 0) return;
  for (const param of entry.parameters) {
    const val = entry.parameterValues.get(param.property) ?? param.default;
    sdk.setPropertyValue(param.property, val);
  }
  entry.parametersDirty = false;
}

function resolveAssetUrl(baseUrl: string, assetPath: string): string {
  if (!assetPath || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(assetPath)) return assetPath;
  return `${baseUrl}${assetPath}`;
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}

function unbind(entry: RegisteredWasmMod): void {
  entry.readBatch?.dispose?.();
  entry.writeBatch?.dispose?.();
  entry.boundSdk = null;
  entry.readBatch = null;
  entry.writeBatch = null;
  entry.lastSimTime = null;
}

/** Property batches contain native handles and must be released before the SDK. */
export function releaseWasmModBatches(sdk: JSBSimSdk): void {
  for (const entry of registered.values()) if (entry.boundSdk === sdk) {
    unbind(entry);
    entry.monitor.reset();
  }
}

function bindSdkBatches(entry: RegisteredWasmMod, sdk: JSBSimSdk): void {
  if (entry.boundSdk === sdk) return;
  unbind(entry);
  entry.boundSdk = sdk;
  entry.parametersDirty = true;
  if (typeof sdk.createPropertyBatch === "function") {
    try {
      entry.readBatch = sdk.createPropertyBatch(entry.readProperties, { create: true });
    } catch {
      entry.readBatch = null;
    }
    try {
      entry.writeBatch = sdk.createPropertyBatch(entry.writeProperties, { create: true });
    } catch {
      entry.writeBatch = null;
    }
  }
  entry.runner?.reset();
  entry.fault = null;
  entry.writeFailed = false;
  entry.monitor.reset();
}

async function loadRunner(entry: RegisteredWasmMod): Promise<void> {
  try {
    let bytes = entry.program;
    if (!bytes) {
      const response = await fetch(entry.wasmUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${entry.wasmUrl}`);
      bytes = new Uint8Array(await response.arrayBuffer());
      const expected = entry.spec.sha256;
      if (expected) {
        const actual = await sha256Hex(bytes);
        if (actual && actual.toLowerCase() !== expected.toLowerCase()) {
          throw new Error(`WASM SHA-256 mismatch for ${entry.modId}: expected ${expected}, got ${actual}.`);
        }
      }
    }
    if (entry.disposed) return;
    const runner = await createWasmModRunner(bytes, {
      sampleRateHz: 120,
      numInputs: entry.readProperties.length,
      numOutputs: entry.writeProperties.length,
      onRunnerEvent(event) {
        if (entry.disposed) return;
        const { kind, elapsedMs, strikes, index, status } = event;
        const reason = kind === "budget" ? "WASM frame over budget" :
          kind === "nonfinite" ? "Non-finite output " + entry.writeProperties[index!] : "WASM " + kind;
        entry.monitor.status(kind.toUpperCase(),reason,kind==="budget"?"warn":"error",
          entry.lastSimTime ?? 0,{elapsedMs,strikes,budgetMs:2,index:index ?? -1,status:status ?? 0},
          {aircraftId:entry.lastAircraft,phase:"step",path:index === undefined ? undefined : entry.writeProperties[index]});
      },
    });
    if (entry.disposed) return;
    entry.runner = runner;
    if (entry.aircraftIds) entry.program = bytes;
    entry.monitor.reset();
    entry.error = null;
  } catch (error: unknown) {
    entry.error = error instanceof Error ? error.message : String(error);
    if (!entry.disposed) entry.monitor.status("LOAD",entry.error,"error",0);
  }
}

/** Registers a mod's sandboxed WASM entry so it runs during the physics step. */
export function registerWasmMod(record: LoadedModRecord): void {
  const wasm = record.manifest.wasm;
  if (!wasm) return;
  if (registered.has(record.manifest.id)) return;
  const definitions = record.manifest.aircraft?.definitions as readonly { id?: string }[] | undefined;
  const aircraftIds = record.manifest.kind === "aircraft" && definitions?.length
    ? new Set(definitions.map(def => def.id).filter((id): id is string => typeof id === "string" && id.length > 0))
    : null;
  try {
    validateWasmDiagnostics(wasm);
    for (const other of registered.values()) {
      if (aircraftIds && other.aircraftIds && ![...aircraftIds].some(id => other.aircraftIds!.has(id))) continue;
      const owned = [...wasm.writeProperties, ...(wasm.parameters ?? []).map(param => param.property)];
      if ((wasm.gearRequestProperty && other.gearIndex >= 0) ||
          owned.some(path => other.writeProperties.includes(path) || other.parameterValues.has(path))) {
        throw new Error("Conflicting WASM output ownership with "+other.modId);
      }
    }
  } catch (error) {
    flightLog.error("wasm/"+record.manifest.id,String(error));
    throw error;
  }
  const entry = createEntry(record.manifest.id, resolveAssetUrl(record.baseUrl, wasm.path), wasm, aircraftIds);
  registered.set(entry.modId, entry);
  if (entry.parameters.length > 0) notifyParameterChange();
  entry.loading = loadRunner(entry);
}

function createEntry(modId: string, wasmUrl: string, wasm: ModWasmEntry,
  aircraftIds: ReadonlySet<string> | null, isolated = false): RegisteredWasmMod {
  const parameters = (wasm.parameters ?? []).map(spec => ({
    ...spec,
    default: clampParameterValue(spec, spec.default),
  }));
  const parameterValues = new Map<string, number>(parameters.map(p => [p.property, p.default]));
  return {
    modId,
    // Keep secondary diagnostics out of the active aircraft's Flight Controller tab.
    monitor: new ModMonitor(isolated ? modId + "/secondary" : modId,
      isolated ? new Set<string>() : aircraftIds, wasm.diagnostics, wasm.writeProperties),
    usesCamera: wasm.readProperties.some(path => path === "view/camera-heading-rad" || path === "view/camera-heading-valid"),
    writeFailed: false,
    gearIndex: wasm.gearRequestProperty ? wasm.writeProperties.indexOf(wasm.gearRequestProperty) : -1,
    aircraftIds,
    wasmUrl,
    spec: wasm,
    readProperties: [...wasm.readProperties],
    writeProperties: [...wasm.writeProperties],
    parameters,
    parameterValues,
    parametersDirty: parameters.length > 0,
    runner: null,
    loading: null,
    error: null,
    fault: null,
    disposed: false,
    boundSdk: null,
    readBatch: null,
    writeBatch: null,
    readValues: new Float64Array(wasm.readProperties.length),
    writeValues: new Float64Array(wasm.writeProperties.length),
    lastSimTime: null,
  };
}

function disposeEntry(entry: RegisteredWasmMod): void {
  if (entry.disposed) return;
  entry.disposed = true;
  unbind(entry);
  entry.monitor.dispose();
  entry.runner = null;
  entry.program = undefined;
}

/** A second airborne copy of an installed aircraft needs its own WASM memory,
 * parameter values, property batches, fault latch and integrator clock. */
export async function createIsolatedAircraftController(aircraftId: string, sdk: JSBSimSdk,
  parameters: Readonly<Record<string, number>>) {
  const source = [...registered.values()].find(entry => entry.aircraftIds?.has(aircraftId));
  if (!source) throw new Error(`No installed WASM controller for ${aircraftId}.`);
  await source.loading;
  if (!source.program || source.disposed) throw new Error(source.error ?? `Controller for ${aircraftId} is unavailable.`);
  const entry = createEntry(source.modId, source.wasmUrl, source.spec, new Set([aircraftId]), true);
  try {
    for (const [key, value] of Object.entries(parameters)) {
      const spec = entry.parameters.find(param => param.property === key);
      if (!spec || !Number.isFinite(value)) throw new Error(`Invalid controller setting ${key} for ${aircraftId}.`);
      entry.parameterValues.set(key, clampParameterValue(spec, value));
    }
    entry.program = source.program;
    await loadRunner(entry);
    if (entry.error || source.disposed) throw new Error(entry.error ?? `Controller for ${aircraftId} was removed.`);
    const entries = [entry];
    return {
      step(context: Omit<WasmModStepContext, "sdk" | "aircraftId">) {
        if (entry.disposed || source.disposed) throw new Error(`Controller for ${aircraftId} was removed.`);
        stepEntries(entries, { ...context, sdk, aircraftId });
      },
      dispose() { disposeEntry(entry); },
    };
  } catch (error) {
    disposeEntry(entry);
    throw error;
  }
}

/** Removes a mod's WASM runtime entry when uninstalled. */
export function unregisterWasmMod(modId: string): void {
  const entry = registered.get(modId);
  if (!entry) return;
  disposeEntry(entry);
  registered.delete(modId);
  if (entry.parameters.length > 0) notifyParameterChange();
}

/** Subscribes to Flight Controller parameter registrations or live value updates. */
export function subscribeFlightControllerParameters(listener: () => void): () => void {
  paramListeners.add(listener);
  return () => { paramListeners.delete(listener); };
}

/** Returns a stable snapshot of tunable Flight Controller parameters for the active aircraft. */
export function getFlightControllerParameters(aircraftId: string): readonly FlightControllerParameterEntry[] {
  const cached = cachedSnapshots.get(aircraftId);
  if (cached && cached.version === paramVersion) return cached.entries;
  const entries: FlightControllerParameterEntry[] = [];
  for (const entry of registered.values()) {
    if (entry.aircraftIds && !entry.aircraftIds.has(aircraftId)) continue;
    for (const param of entry.parameters) {
      entries.push({
        ...param,
        modId: entry.modId,
        value: entry.parameterValues.get(param.property) ?? param.default,
      });
    }
  }
  cachedSnapshots.set(aircraftId, { version: paramVersion, entries });
  return entries;
}

/** Updates one Flight Controller parameter and pushes it to the live JSBSim property tree. */
export function setFlightControllerParameter(aircraftId: string, property: string, value: number): void {
  let changed = false;
  for (const entry of registered.values()) {
    if (entry.aircraftIds && !entry.aircraftIds.has(aircraftId)) continue;
    const spec = entry.parameters.find(param => param.property === property);
    if (!spec) continue;
    const clamped = clampParameterValue(spec, value);
    if (entry.parameterValues.get(property) === clamped) continue;
    entry.parameterValues.set(property, clamped);
    entry.parametersDirty = true;
    if (entry.boundSdk) {
      try {
        entry.boundSdk.setPropertyValue(property, clamped);
        entry.parametersDirty = false;
      } catch (error) {
        entry.monitor.status("FRAME", `Parameter ${property} failed. ${String(error)}`, "error", entry.lastSimTime ?? 0);
      }
    }
    changed = true;
  }
  if (changed) notifyParameterChange();
}

/** Resets every Flight Controller parameter on the active aircraft back to its manifest default. */
export function resetFlightControllerParameters(aircraftId: string): void {
  let changed = false;
  for (const entry of registered.values()) {
    if (entry.aircraftIds && !entry.aircraftIds.has(aircraftId)) continue;
    for (const spec of entry.parameters) {
      if (entry.parameterValues.get(spec.property) !== spec.default) {
        entry.parameterValues.set(spec.property, spec.default);
        entry.parametersDirty = true;
        changed = true;
      }
    }
    if (entry.parametersDirty && entry.boundSdk) applyEntryParametersToSdk(entry, entry.boundSdk);
  }
  if (changed) notifyParameterChange();
}

/** Reads the current value of a semantic Flight Controller role (e.g. max-climb-mps) if declared. */
export function getFlightControllerRoleValue(
  aircraftId: string,
  role: NonNullable<ModWasmParameter["role"]>,
): number | null {
  for (const entry of registered.values()) {
    if (entry.aircraftIds && !entry.aircraftIds.has(aircraftId)) continue;
    const spec = entry.parameters.find(param => param.role === role);
    if (spec) return entry.parameterValues.get(spec.property) ?? spec.default;
  }
  return null;
}

/** Resets every loaded WASM mod's internal state (e.g. on relocation or reset). */
export function resetWasmMods(sdk?: JSBSimSdk): void {
  for (const entry of registered.values()) {
    if (sdk && entry.boundSdk !== sdk) continue;
    entry.lastSimTime = null;
    entry.runner?.reset();
    entry.fault = null;
    entry.writeFailed = false;
    entry.parametersDirty = true;
    if (entry.runner) entry.monitor.reset();
  }
}

/** Returns true when at least one registered WASM mod applies to this aircraft. */
export function hasActiveWasmMod(aircraftId: string): boolean {
  for (const entry of registered.values()) {
    if (!entry.aircraftIds || entry.aircraftIds.has(aircraftId)) return true;
  }
  return false;
}

/** Await active modules before the first native step. Other aircraft can finish loading later. */
export async function waitForWasmMods(aircraftId?: string): Promise<void> {
  const active = [...registered.values()].filter(entry =>
    !aircraftId || !entry.aircraftIds || entry.aircraftIds.has(aircraftId));
  await Promise.all(active.map(entry => entry.loading));
  const failed = active.find(entry => !entry.disposed && entry.error);
  if (failed) throw new Error(failed.error!);
}

export function needsCameraHeading(aircraftId: string): boolean {
  for (const m of registered.values()) if (m.usesCamera && (!m.aircraftIds || m.aircraftIds.has(aircraftId))) return true;
  return false;
}

/** Steps every active WASM mod once before JSBSim integrates the current tick. */
export function stepWasmMods(context: WasmModStepContext): void {
  if (registered.size === 0) return;
  stepEntries(registered.values(), context);
}

function stepEntries(entries: Iterable<RegisteredWasmMod>, context: WasmModStepContext): void {
  const { dtSeconds, sdk, aircraftId, terrainMeters } = context;
  for (const entry of entries) {
    if (entry.aircraftIds && !entry.aircraftIds.has(aircraftId)) continue;
    if (entry.error) throw new Error(entry.error);
    if (entry.writeFailed) {
      const message = "Reset required after a failed property write";
      if (context.onFault?.(entry.modId, message)) {
        entry.fault = message;
        continue;
      }
      throw new Error(message);
    }
    if (entry.fault) {
      if (context.onFault?.(entry.modId, entry.fault)) continue;
      throw new Error(entry.fault);
    }
    if (!entry.runner) throw new Error("WASM module still loading. " + entry.modId);
    let phase = "bind";
    try {
      if (entry.lastAircraft !== aircraftId) {
        entry.lastAircraft = aircraftId;
        unbind(entry);
      }
      bindSdkBatches(entry, sdk);
      const time = sdk.getPropertyValue("simulation/sim-time-sec");
      if (!Number.isFinite(time) || !(dtSeconds > 0) || !Number.isFinite(dtSeconds)) {
        throw new Error("Invalid simulation time or timestep");
      }
      const now = time;
      if (entry.lastSimTime !== null && (now < entry.lastSimTime ||
          now-entry.lastSimTime > Math.max(.25,3*dtSeconds))) {
        entry.runner.reset();
        entry.monitor.reset();
        entry.writeFailed = false;
        entry.parametersDirty = true;
      }
      if (entry.writeFailed) throw new Error("Reset required after a failed property write");
      entry.lastSimTime = now;
      phase = "read";
      if (entry.parametersDirty) applyEntryParametersToSdk(entry,sdk);
      const injected: Record<string,number> = {
        "view/camera-heading-rad": context.cameraHeadingRad ?? 0,
        "view/camera-heading-valid": Number(context.cameraHeadingValid && Number.isFinite(context.cameraHeadingRad) || false),
        "gear/command-sequence": context.gearCommandSequence ?? 0,
        "environment/terrain-valid": Number(Number.isFinite(terrainMeters)),
        "environment/terrain-elevation-m": Number.isFinite(terrainMeters) ? terrainMeters! : 0,
      };
      for (const key of Object.keys(injected)) {
        if (!Number.isFinite(injected[key])) throw new Error("Invalid host input " + key);
        if (entry.readProperties.includes(key) || key === "environment/terrain-elevation-m") {
          sdk.setPropertyValue(key,injected[key]!);
        }
      }
      const { readValues,readProperties,writeProperties } = entry;
      if (entry.readBatch) entry.readBatch.read(readValues);
      for (let i=0; i<readValues.length; i++) {
        const key=readProperties[i]!;
        const raw = entry.readBatch ? readValues[i]! : sdk.getPropertyValue(key);
        if (!Number.isFinite(raw)) {
          const message = `Invalid input ${key} at slot ${i}. Received ${raw}`;
          entry.monitor.status("FRAME",message,"error",now,{index:i},{aircraftId,phase,path:key});
          throw new Error(message);
        }
        readValues[i] = entry.parameterValues.get(key) ?? (Object.hasOwn(injected,key) ? injected[key]! : raw);
      }
      phase = "step";
      const outputs=entry.runner.step(dtSeconds,readValues);
      if (entry.runner.disabled || outputs.length !== writeProperties.length) throw new Error("Invalid WASM frame");
      const gear = outputs[entry.gearIndex];
      if (entry.gearIndex >= 0 && gear !== 0 && gear !== 1) throw new Error("Invalid gear request");
      const mask = entry.monitor.validateMask(outputs);
      phase = "write";
      entry.writeValues.set(outputs);
      entry.writeFailed = true;
      if (entry.writeBatch) entry.writeBatch.write(entry.writeValues);
      else outputs.forEach((value,i) => sdk.setPropertyValue(writeProperties[i]!,value));
      if (entry.gearIndex >= 0) context.syncGear?.(gear === 1);
      entry.writeFailed = false;
      entry.monitor.tick(outputs,now,dtSeconds,aircraftId,mask);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!entry.monitor.rows.some(r => r.severity === "error" && ["DISABLED","TRAP","BOUNDS","STATUS","NONFINITE","FRAME"].includes(r.code))) {
        entry.monitor.status("FRAME",message,"error",entry.lastSimTime ?? 0,{},{aircraftId,phase});
      }
      entry.fault = message;
      if (context.onFault?.(entry.modId, message)) continue;
      entry.fault = null;
      throw error;
    }
  }
}
