import { describe, expect, it, vi, afterEach } from "vitest";
import { createWasmModRunner } from "@0sfs/mods/wasmRunner";
import {
  getFlightControllerParameters,
  getFlightControllerRoleValue,
  registerWasmMod,
  resetFlightControllerParameters,
  setFlightControllerParameter,
  stepWasmMods,
  unregisterWasmMod,
  waitForWasmMods,
} from "./wasmModRuntime";
import type { LoadedModRecord } from "@0sfs/mods";
import type { JSBSimSdk } from "@felipegalind0/jsbsim";

function leb(n: number): number[] {
  const out: number[] = [];
  let v = n;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function sleb(n: number): number[] {
  const out: number[] = [];
  let more = true;
  let v = n;
  while (more) {
    let b = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) more = false;
    else b |= 0x80;
    out.push(b);
  }
  return out;
}

function wasmSection(id: number, body: number[]): number[] {
  return [id, ...leb(body.length), ...body];
}

function wasmStr(s: string): number[] {
  const bytes = Array.from(new TextEncoder().encode(s));
  return [...leb(bytes.length), ...bytes];
}

function wasmFuncBody(code: number[]): number[] {
  const body = [0x00, ...code, 0x0b];
  return [...leb(body.length), ...body];
}

// Minimal valid zero-import WASM module implementing ABI v1:
//   - 1 page min, 2 pages max linear memory
//   - osfs_mod_abi_version() -> 1
//   - osfs_mod_init(sr, nin, nout) -> 0
//   - osfs_mod_reset() -> void
//   - osfs_mod_input_ptr() -> 0
//   - osfs_mod_output_ptr() -> 64
//   - osfs_mod_step(dt) -> writes (input[0] * 2.0) to output[0] and (input[1] + dt) to output[1], returns 0
const MINIMAL_ABI_V1_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  ...wasmSection(1, [
    4,
    0x60, 0, 1, 0x7f,                         // 0: () -> i32
    0x60, 3, 0x7c, 0x7f, 0x7f, 1, 0x7f,       // 1: (f64, i32, i32) -> i32
    0x60, 0, 0,                               // 2: () -> ()
    0x60, 1, 0x7c, 1, 0x7f,                   // 3: (f64) -> i32
  ]),
  ...wasmSection(3, [6, 0, 1, 2, 0, 0, 3]),
  ...wasmSection(5, [1, 1, 1, 2]),
  ...wasmSection(7, [
    7,
    ...wasmStr("memory"), 0x02, 0,
    ...wasmStr("osfs_mod_abi_version"), 0x00, 0,
    ...wasmStr("osfs_mod_init"), 0x00, 1,
    ...wasmStr("osfs_mod_reset"), 0x00, 2,
    ...wasmStr("osfs_mod_input_ptr"), 0x00, 3,
    ...wasmStr("osfs_mod_output_ptr"), 0x00, 4,
    ...wasmStr("osfs_mod_step"), 0x00, 5,
  ]),
  ...wasmSection(10, [
    6,
    ...wasmFuncBody([0x41, 0x01]),                                      // abi_version -> 1
    ...wasmFuncBody([0x41, 0x00]),                                      // init -> 0
    ...wasmFuncBody([]),                                                // reset
    ...wasmFuncBody([0x41, 0x00]),                                      // input_ptr -> 0
    ...wasmFuncBody([0x41, ...sleb(64)]),                               // output_ptr -> 64
    ...wasmFuncBody([
      0x41, ...sleb(64),                                                // addr 64
      0x41, 0x00, 0x2b, 0x03, 0x00,                                     // f64.load [0]
      0x41, 0x00, 0x2b, 0x03, 0x00,                                     // f64.load [0]
      0xa0,                                                             // f64.add
      0x39, 0x03, 0x00,                                                 // f64.store [64]
      0x41, ...sleb(72),                                                // addr 72
      0x41, 0x08, 0x2b, 0x03, 0x00,                                     // f64.load [8]
      0x20, 0x00,                                                       // local.get 0 (dt)
      0xa0,                                                             // f64.add
      0x39, 0x03, 0x00,                                                 // f64.store [72]
      0x41, 0x00,                                                       // return 0
    ]),
  ]),
]);

function makeFakeSdk(initial: Record<string, number>): JSBSimSdk & { props: Map<string, number> } {
  const props = new Map(Object.entries(initial));
  return {
    props,
    getPropertyValue: (name: string) => props.get(name) ?? 0,
    setPropertyValue: (name: string, value: number) => { props.set(name, value); },
  } as unknown as JSBSimSdk & { props: Map<string, number> };
}

describe("wasmModRuntime", () => {
  afterEach(() => {
    unregisterWasmMod("test/sample-aircraft");
    vi.restoreAllMocks();
  });

  it("supports explicit numOutputs in createWasmModRunner", async () => {
    const runner = await createWasmModRunner(MINIMAL_ABI_V1_WASM, {
      sampleRateHz: 120,
      numInputs: 2,
      numOutputs: 2,
    });
    const out = runner.step(0.5, [3.0, 10.0]);
    expect(out).toEqual([6.0, 10.5]);
  });

  it("steps an aircraft WASM mod only when its aircraft is selected", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(MINIMAL_ABI_V1_WASM, { status: 200 })));
    const record = {
      baseUrl: "https://example.test/mod/",
      manifest: {
        schemaVersion: 1,
        id: "test/sample-aircraft",
        kind: "aircraft",
        name: "Sample",
        summary: "Sample",
        execution: "wasm",
        provenance: { owner: "test", repository: "https://example.test/mod", license: "MIT", authors: ["test"] },
        wasm: {
          path: "mod.wasm",
          readProperties: ["in/a", "in/b"],
          writeProperties: ["out/double-a", "out/b-plus-dt"],
        },
        aircraft: {
          family: { id: "sample" },
          definitions: [{ id: "sample-craft" }],
          fdmProfiles: {},
        },
      },
      dependencies: [],
    } as unknown as LoadedModRecord;

    registerWasmMod(record);
    await waitForWasmMods();

    const sdk = makeFakeSdk({ "in/a": 4.5, "in/b": 2.0, "simulation/sim-time-sec": 0.1 });
    stepWasmMods({ dtSeconds: 0.25, sdk, aircraftId: "other-aircraft", terrainMeters: 12 });
    expect(sdk.props.get("out/double-a")).toBeUndefined();

    stepWasmMods({ dtSeconds: 0.25, sdk, aircraftId: "sample-craft", terrainMeters: 12 });
    expect(sdk.props.get("out/double-a")).toBeCloseTo(9.0, 6);
    expect(sdk.props.get("out/b-plus-dt")).toBeCloseTo(2.25, 6);
    expect(sdk.props.get("environment/terrain-elevation-m")).toBe(12);
  });

  it("exposes live-tunable Flight Controller parameters and syncs them into JSBSim", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(MINIMAL_ABI_V1_WASM, { status: 200 })));
    const record = {
      baseUrl: "https://example.test/mod/",
      manifest: {
        schemaVersion: 1,
        id: "test/sample-aircraft",
        kind: "aircraft",
        name: "Sample",
        summary: "Sample",
        execution: "wasm",
        provenance: { owner: "test", repository: "https://example.test/mod", license: "MIT", authors: ["test"] },
        wasm: {
          path: "mod.wasm",
          readProperties: ["in/a", "in/b"],
          writeProperties: ["out/double-a", "out/b-plus-dt"],
          parameters: [
            {
              property: "in/a",
              label: "Max climb rate",
              section: "Vertical",
              unit: "m/s",
              min: 1,
              max: 10,
              step: 0.5,
              default: 5.5,
              role: "max-climb-mps",
            },
          ],
        },
        aircraft: {
          family: { id: "sample" },
          definitions: [{ id: "sample-craft" }],
          fdmProfiles: {},
        },
      },
      dependencies: [],
    } as unknown as LoadedModRecord;

    registerWasmMod(record);
    await waitForWasmMods();

    expect(getFlightControllerParameters("other-aircraft")).toHaveLength(0);
    expect(getFlightControllerParameters("sample-craft")).toHaveLength(1);
    expect(getFlightControllerRoleValue("sample-craft", "max-climb-mps")).toBe(5.5);

    const sdk = makeFakeSdk({ "in/b": 1.0, "simulation/sim-time-sec": 0.1 });
    stepWasmMods({ dtSeconds: 0.25, sdk, aircraftId: "sample-craft", terrainMeters: 0 });
    expect(sdk.props.get("in/a")).toBe(5.5);
    expect(sdk.props.get("out/double-a")).toBeCloseTo(11.0, 6);

    setFlightControllerParameter("sample-craft", "in/a", 8.5);
    expect(getFlightControllerRoleValue("sample-craft", "max-climb-mps")).toBe(8.5);
    expect(sdk.props.get("in/a")).toBe(8.5);
    stepWasmMods({ dtSeconds: 0.25, sdk, aircraftId: "sample-craft", terrainMeters: 0 });
    expect(sdk.props.get("out/double-a")).toBeCloseTo(17.0, 6);

    resetFlightControllerParameters("sample-craft");
    expect(getFlightControllerRoleValue("sample-craft", "max-climb-mps")).toBe(5.5);
    expect(sdk.props.get("in/a")).toBe(5.5);
  });
});
