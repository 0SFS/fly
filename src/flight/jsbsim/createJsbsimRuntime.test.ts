import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@felipegalind0/jsbsim", async importOriginal => ({
  ...await importOriginal<typeof import("@felipegalind0/jsbsim")>(),
  JSBSimSdk: { create: vi.fn() },
}));
vi.mock("./hydrateJsbsimData", () => ({ downloadJsbsimData: vi.fn() }));

import { createJsbsimRuntime } from "./createJsbsimRuntime";
import { buildIdentity, JSBSimSdk } from "@felipegalind0/jsbsim";
import { downloadJsbsimData } from "./hydrateJsbsimData";
import { AIRCRAFT_IDS } from "@0sfs/aircraft/aircraftIds";
import * as profiles from "./fdmProfiles";
import { readFlightState } from "@0sfs/ground-contact/ecefBridge";
import { captureSimulation } from "@0sfs/ground-contact/safeFlightState";

const createMockSdk = () => {
  let deltaT = Number.NaN;
  return {
    configurePaths: vi.fn(), loadModel: vi.fn(() => true), runIc: vi.fn(() => true),
    setPropertyValue: vi.fn(), getPropertyValue: vi.fn(), setDt: vi.fn((seconds: number) => { deltaT = seconds; }),
    getDeltaT: vi.fn(() => deltaT), writeDataFile: vi.fn(),
    getPropertyCatalog: vi.fn(() => AIRCRAFT_IDS.flatMap(id =>
      (profiles.getFdmProfile(id).requiredReadOnlyModelProperties ?? []).map(path => `${path} (R)`))),
    on: vi.fn(), off: vi.fn(), destroy: vi.fn(), delete: vi.fn(), setRunMode: vi.fn(),
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(downloadJsbsimData).mockResolvedValue([]);
});

describe("createJsbsimRuntime", () => {
  it("honours an explicit model rate only for that flight", async () => {
    const sdk = createMockSdk();
    vi.mocked(JSBSimSdk.create).mockResolvedValue(sdk as never);
    const profile = profiles.getFdmProfile("cessna-172");
    const lookup = vi.spyOn(profiles, "getFdmProfile").mockReturnValueOnce({ ...profile, requiresPhysicsHz: 120 });
    try {
      for (const rate of [120, 60]) {
        const runtime = await createJsbsimRuntime({ physicsHz: 60 });
        expect(runtime.physicsHz).toBe(rate);
        expect(sdk.setDt).toHaveBeenLastCalledWith(1 / rate);
        runtime.dispose();
      }
    } finally { lookup.mockRestore(); }
  });

  it("delegates native lifetime to SDK destroy exactly once", async () => {
    const sdk = createMockSdk();
    vi.mocked(JSBSimSdk.create).mockResolvedValue(sdk as never);
    const runtime = await createJsbsimRuntime();
    expect(runtime.identity.build).toEqual(buildIdentity);
    expect(runtime.identity.assets.wasmUrl).toContain("jsbsim_wasm");
    runtime.dispose();
    runtime.dispose();
    expect(sdk.off).toHaveBeenCalledTimes(2);
    expect(sdk.destroy).toHaveBeenCalledOnce();
    expect(sdk.delete).not.toHaveBeenCalled();
  });

  it("releases both native property readers before destroying their executive", async () => {
    const sdk = createMockSdk();
    sdk.getPropertyValue.mockReturnValue(0);
    const batches: { dispose: ReturnType<typeof vi.fn> }[] = [];
    Object.assign(sdk, { createPropertyBatch: vi.fn((paths: readonly string[]) => {
      const batch = { missing: [], read: (target: Float64Array) => { target.fill(0); return target; },
        dispose: vi.fn(() => { expect(sdk.destroy).not.toHaveBeenCalled(); }) };
      expect(paths.length).toBeGreaterThan(0);
      batches.push(batch);
      return batch;
    }) });
    vi.mocked(JSBSimSdk.create).mockResolvedValue(sdk as never);
    const runtime = await createJsbsimRuntime();
    readFlightState(runtime.sdk);
    captureSimulation(runtime.sdk);
    expect(batches).toHaveLength(2);
    runtime.dispose();
    runtime.dispose();
    for (const batch of batches) expect(batch.dispose).toHaveBeenCalledOnce();
    expect(sdk.destroy).toHaveBeenCalledOnce();
  });

  it.each(AIRCRAFT_IDS)(
    "loads only the selected %s package", async aircraftId => {
      const sdk = createMockSdk();
      vi.mocked(JSBSimSdk.create).mockResolvedValue(sdk as never);
      const runtime = await createJsbsimRuntime({ aircraftId });
      expect(downloadJsbsimData).toHaveBeenCalledWith(undefined, undefined, aircraftId);
      expect(sdk.loadModel).toHaveBeenCalledWith(profiles.getFdmProfile(aircraftId).model);
      expect(runtime.identity.aircraftId).toBe(aircraftId);
      runtime.dispose();
    },
  );

  it.each([[undefined, 60], [30, 30], [60, 60], [120, 120]] as const)(
    "initializes the native model for %s Hz physics as %i Hz and says so", async (physicsHz, expected) => {
      const sdk = createMockSdk();
      vi.mocked(JSBSimSdk.create).mockResolvedValue(sdk as never);
      const runtime = await createJsbsimRuntime(physicsHz === undefined ? {} : { physicsHz });
      expect(runtime.physicsHz).toBe(expected);
      expect(sdk.setDt).toHaveBeenCalledExactlyOnceWith(1 / expected);
      runtime.dispose();
    },
  );

  it("rejects an unsupported physics rate before creating a native runtime or downloading data", async () => {
    await expect(createJsbsimRuntime({ physicsHz: 90 as never })).rejects.toThrow("Unsupported physics rate: 90 Hz");
    expect(JSBSimSdk.create).not.toHaveBeenCalled();
    expect(downloadJsbsimData).not.toHaveBeenCalled();
  });

  it("rejects an unknown aircraft before creating a native runtime or downloading data", async () => {
    await expect(createJsbsimRuntime({ aircraftId: "unknown" as never })).rejects.toThrow("Unsupported aircraft");
    expect(JSBSimSdk.create).not.toHaveBeenCalled();
    expect(downloadJsbsimData).not.toHaveBeenCalled();
  });

  it("releases a late SDK allocation after aircraft downloading fails", async () => {
    const sdk = createMockSdk();
    let resolveSdk!: (value: Awaited<ReturnType<typeof JSBSimSdk.create>>) => void;
    vi.mocked(JSBSimSdk.create).mockReturnValue(new Promise(resolve => { resolveSdk = resolve; }));
    vi.mocked(downloadJsbsimData).mockRejectedValueOnce(new Error("data unavailable"));
    await expect(createJsbsimRuntime()).rejects.toThrow("data unavailable");
    expect(sdk.destroy).not.toHaveBeenCalled();
    resolveSdk(sdk as never);
    await Promise.resolve();
    expect(sdk.destroy).toHaveBeenCalledOnce();
    expect(sdk.delete).not.toHaveBeenCalled();
  });

  it("unsubscribes and destroys the SDK when model initialization fails", async () => {
    const sdk = createMockSdk();
    sdk.loadModel.mockReturnValue(false);
    vi.mocked(JSBSimSdk.create).mockResolvedValue(sdk as never);
    await expect(createJsbsimRuntime()).rejects.toThrow("failed to load");
    expect(sdk.off).toHaveBeenCalledTimes(2);
    expect(sdk.destroy).toHaveBeenCalledOnce();
    expect(sdk.delete).not.toHaveBeenCalled();
  });

  it("releases the SDK when aircraft data requires an unavailable native observation", async () => {
    const sdk = createMockSdk();
    sdk.getPropertyCatalog.mockReturnValue(["propulsion/engine/body-force-z-lbs (RW)"]);
    vi.mocked(JSBSimSdk.create).mockResolvedValue(sdk as never);
    await expect(createJsbsimRuntime({ aircraftId: "f-35b" })).rejects.toThrow("required native read-only");
    expect(sdk.runIc).not.toHaveBeenCalled();
    expect(sdk.off).toHaveBeenCalledTimes(2);
    expect(sdk.destroy).toHaveBeenCalledOnce();
  });
});
