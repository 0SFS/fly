import { createWasmModRunner, type WasmModRunner } from "@0sfs/mods/wasmRunner";
import type { LoadedModRecord, ModWasmParameter } from "@0sfs/mods";
import type { JSBSimSdk, PropertyBatch } from "@felipegalind0/jsbsim";

export interface FlightControllerParameterEntry extends ModWasmParameter {
  readonly modId: string;
  readonly value: number;
}

interface RegisteredWasmMod {
  readonly modId: string;
  /** When non-null, steps only while one of these aircraft IDs is active. */
  readonly aircraftIds: ReadonlySet<string> | null;
  readonly wasmUrl: string;
  readonly sha256?: string;
  readonly readProperties: readonly string[];
  readonly writeProperties: readonly string[];
  readonly parameters: readonly ModWasmParameter[];
  readonly parameterValues: Map<string, number>;
  parametersDirty: boolean;
  runner: WasmModRunner | null;
  loading: Promise<void> | null;
  error: string | null;
  disposed: boolean;
  boundSdk: JSBSimSdk | null;
  readBatch: PropertyBatch | null;
  writeBatch: PropertyBatch | null;
  readValues: Float64Array;
  writeValues: Float64Array;
  lastSimTime: number | null;
}

export interface WasmModStepContext {
  readonly dtSeconds: number;
  readonly sdk: JSBSimSdk;
  readonly aircraftId: string;
  readonly terrainMeters: number | null;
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
  return Math.min(spec.max, Math.max(spec.min, value));
}

function sanitizeParameters(raw: readonly ModWasmParameter[] | undefined): ModWasmParameter[] {
  if (!Array.isArray(raw)) return [];
  const valid: ModWasmParameter[] = [];
  for (const item of raw) {
    if (!item || typeof item.property !== "string" || !item.property || typeof item.label !== "string" || !item.label) continue;
    if (!Number.isFinite(item.min) || !Number.isFinite(item.max) || item.max <= item.min) continue;
    if (!Number.isFinite(item.step) || item.step <= 0 || !Number.isFinite(item.default)) continue;
    valid.push({ ...item, default: clampParameterValue(item, item.default) });
  }
  return valid;
}

function applyEntryParametersToSdk(entry: RegisteredWasmMod, sdk: JSBSimSdk): void {
  if (entry.parameters.length === 0) return;
  for (const param of entry.parameters) {
    const val = entry.parameterValues.get(param.property) ?? param.default;
    try { sdk.setPropertyValue(param.property, val); } catch { /* optional */ }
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

function bindSdkBatches(entry: RegisteredWasmMod, sdk: JSBSimSdk): void {
  if (entry.boundSdk === sdk) return;
  entry.boundSdk = sdk;
  entry.readBatch = null;
  entry.writeBatch = null;
  entry.lastSimTime = null;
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
}

async function loadRunner(entry: RegisteredWasmMod): Promise<void> {
  try {
    const response = await fetch(entry.wasmUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${entry.wasmUrl}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (entry.sha256) {
      const actual = await sha256Hex(bytes);
      if (actual && actual.toLowerCase() !== entry.sha256.toLowerCase()) {
        throw new Error(`WASM SHA-256 mismatch for ${entry.modId}: expected ${entry.sha256}, got ${actual}.`);
      }
    }
    if (entry.disposed) return;
    entry.runner = await createWasmModRunner(bytes, {
      sampleRateHz: 120,
      numInputs: entry.readProperties.length,
      numOutputs: entry.writeProperties.length,
      onDiagnostic: message => console.warn(`[0sfs/wasm-mod:${entry.modId}] ${message}`),
    });
    entry.error = null;
  } catch (error: unknown) {
    entry.error = error instanceof Error ? error.message : String(error);
    console.error(`[0sfs/wasm-mod:${entry.modId}] Failed to load WASM module:`, entry.error);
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
  const parameters = sanitizeParameters(wasm.parameters);
  const parameterValues = new Map<string, number>(parameters.map(p => [p.property, p.default]));
  const entry: RegisteredWasmMod = {
    modId: record.manifest.id,
    aircraftIds,
    wasmUrl: resolveAssetUrl(record.baseUrl, wasm.path),
    sha256: wasm.sha256,
    readProperties: [...wasm.readProperties],
    writeProperties: [...wasm.writeProperties],
    parameters,
    parameterValues,
    parametersDirty: parameters.length > 0,
    runner: null,
    loading: null,
    error: null,
    disposed: false,
    boundSdk: null,
    readBatch: null,
    writeBatch: null,
    readValues: new Float64Array(wasm.readProperties.length),
    writeValues: new Float64Array(wasm.writeProperties.length),
    lastSimTime: null,
  };
  registered.set(entry.modId, entry);
  if (parameters.length > 0) notifyParameterChange();
  entry.loading = loadRunner(entry);
}

/** Removes a mod's WASM runtime entry when uninstalled. */
export function unregisterWasmMod(modId: string): void {
  const entry = registered.get(modId);
  if (!entry) return;
  entry.disposed = true;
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
      try { entry.boundSdk.setPropertyValue(property, clamped); } catch { /* optional */ }
      entry.parametersDirty = false;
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
export function resetWasmMods(): void {
  for (const entry of registered.values()) {
    entry.lastSimTime = null;
    entry.runner?.reset();
  }
}

/** Returns true when at least one registered WASM mod applies to this aircraft. */
export function hasActiveWasmMod(aircraftId: string): boolean {
  for (const entry of registered.values()) {
    if (!entry.aircraftIds || entry.aircraftIds.has(aircraftId)) return true;
  }
  return false;
}

/** Awaits pending WASM loads for tests or aircraft switches. */
export async function waitForWasmMods(): Promise<void> {
  const pending = [...registered.values()].map(entry => entry.loading).filter((p): p is Promise<void> => p !== null);
  await Promise.all(pending);
}

/** Steps every active WASM mod once before JSBSim integrates the current tick. */
export function stepWasmMods(context: WasmModStepContext): void {
  if (registered.size === 0) return;
  const { dtSeconds, sdk, aircraftId, terrainMeters } = context;
  let wroteTerrain = false;
  for (const entry of registered.values()) {
    if (entry.aircraftIds && !entry.aircraftIds.has(aircraftId)) continue;
    if (!entry.runner || entry.runner.disabled) continue;
    bindSdkBatches(entry, sdk);
    if (entry.parametersDirty) applyEntryParametersToSdk(entry, sdk);
    if (!wroteTerrain && terrainMeters !== null && Number.isFinite(terrainMeters)) {
      try { sdk.setPropertyValue("environment/terrain-elevation-m", terrainMeters); } catch { /* optional */ }
      wroteTerrain = true;
    }
    let simTime = NaN;
    try { simTime = sdk.getPropertyValue("simulation/sim-time-sec"); } catch { simTime = NaN; }
    if (Number.isFinite(simTime)) {
      if (entry.lastSimTime !== null && (simTime < entry.lastSimTime || simTime - entry.lastSimTime > Math.max(0.25, 3 * dtSeconds))) {
        entry.runner.reset();
        entry.parametersDirty = true;
        applyEntryParametersToSdk(entry, sdk);
      }
      entry.lastSimTime = simTime;
    }
    if (entry.readBatch) {
      try {
        entry.readBatch.read(entry.readValues);
      } catch {
        entry.boundSdk = null;
        bindSdkBatches(entry, sdk);
        if (entry.readBatch) entry.readBatch.read(entry.readValues);
      }
    } else {
      for (let i = 0; i < entry.readProperties.length; i += 1) {
        try {
          const val = sdk.getPropertyValue(entry.readProperties[i]!);
          entry.readValues[i] = Number.isFinite(val) ? val : 0;
        } catch {
          entry.readValues[i] = 0;
        }
      }
    }
    for (let i = 0; i < entry.readValues.length; i += 1) {
      if (!Number.isFinite(entry.readValues[i])) entry.readValues[i] = 0;
    }
    const outputs = entry.runner.step(dtSeconds, entry.readValues);
    const count = Math.min(outputs.length, entry.writeValues.length);
    for (let i = 0; i < count; i += 1) {
      const val = outputs[i] ?? 0;
      entry.writeValues[i] = Number.isFinite(val) ? val : 0;
    }
    if (entry.writeBatch) {
      try {
        entry.writeBatch.write(entry.writeValues);
      } catch {
        for (let i = 0; i < count; i += 1) {
          try { sdk.setPropertyValue(entry.writeProperties[i]!, entry.writeValues[i]!); } catch { /* ignore */ }
        }
      }
    } else {
      for (let i = 0; i < count; i += 1) {
        try { sdk.setPropertyValue(entry.writeProperties[i]!, entry.writeValues[i]!); } catch { /* ignore */ }
      }
    }
  }
}
