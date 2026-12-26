import { describe, expect, it, vi, afterEach } from "vitest";
import { flightLog } from "@0sfs/logging/flightLog";
import { getModHealth } from "./modHealth";
import { createWasmModRunner } from "@0sfs/mods/wasmRunner";
import {
  getFlightControllerParameters,
  getFlightControllerRoleValue,
  registerWasmMod,
  resetFlightControllerParameters,
  resetWasmMods,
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

describe("flight module frame integrity",()=>{
  afterEach(()=>{unregisterWasmMod("signals");vi.unstubAllGlobals();vi.restoreAllMocks();});
  it("gates only the selected model when a module fails to load", async () => {
    const log = vi.spyOn(flightLog, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    registerWasmMod({ baseUrl: "https://example.test/", manifest: { id: "signals", kind: "aircraft",
      aircraft: { definitions: [{ id: "sample" }] },
      wasm: { path: "test.wasm", readProperties: ["request"], writeProperties: ["out"] },
    } } as unknown as LoadedModRecord);
    await expect(waitForWasmMods("other")).resolves.toBeUndefined();
    await expect(waitForWasmMods("sample")).rejects.toThrow(/503/);
    expect(log).toHaveBeenCalledTimes(1);
    expect(getModHealth("sample")[0]?.code).toBe("LOAD");
    expect(getModHealth("other")).toHaveLength(0);
  });

  it("sends live module faults and host numeric failures to the structured log", async () => {
    const log = vi.spyOn(flightLog, "error").mockImplementation(() => {});
    const clear = vi.spyOn(flightLog, "info").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response(MINIMAL_ABI_V1_WASM)));
    registerWasmMod({ baseUrl: "https://example.test/", manifest: { id: "signals", kind: "aircraft",
      wasm: { path: "test.wasm", readProperties: ["request", "sample"], writeProperties: ["mask", "reading"],
        diagnostics: { maskProperty: "mask", faults: [{ bit: 1, code: "READING", severity: "error",
          message: "Reading invalid", details: ["reading"], assertMs: 0, clearMs: 0 }] } },
    } } as unknown as LoadedModRecord);
    await waitForWasmMods("a");
    const sdk = makeFakeSdk({ request: 1, sample: 2 });
    const dtSeconds = 1 / 120;
    let frame = 0;
    const step = () => {
      sdk.setPropertyValue("simulation/sim-time-sec", frame++ * dtSeconds);
      stepWasmMods({ aircraftId: "a", dtSeconds, sdk, terrainMeters: 10 });
    };
    for (let i = 0; i < 120; i++) step();
    expect(log).toHaveBeenCalledExactlyOnceWith("wasm/signals", "Reading invalid",
      expect.objectContaining({ bit: 1, mask: 2, detail: { reading: 2 + dtSeconds } }));
    sdk.setPropertyValue("request", 0);
    step();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(getModHealth("a")).toHaveLength(0);
    sdk.setPropertyValue("request", Number.MAX_VALUE);
    expect(step).toThrow(/Non-finite/);
    expect(log).toHaveBeenLastCalledWith("wasm/signals", "Non-finite output mask", expect.objectContaining({ index: 0 }));
    expect(sdk.props.get("mask")).toBe(0);
    expect(getModHealth("a")[0]?.code).toBe("NONFINITE");
    sdk.setPropertyValue("request", 0);
    step();
    expect(getModHealth("a")).toHaveLength(0);
    expect(clear).toHaveBeenCalledTimes(2);
  });

  it.each([true,false])("injects view after batch reads (%s), propagates gear and rejects invalid input",async batch=>{
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(MINIMAL_ABI_V1_WASM)));
    registerWasmMod({baseUrl:"https://example.test/",manifest:{id:"signals",kind:"aircraft",
      wasm:{path:"test.wasm",readProperties:["view/camera-heading-rad","command"],
        writeProperties:["out","requested"],gearRequestProperty:"requested"}}} as unknown as LoadedModRecord);
    await waitForWasmMods();
    const sdk=makeFakeSdk({"command":.75});
    if(batch) Object.assign(sdk,{createPropertyBatch:(keys:string[])=>({
      read(a:Float64Array){a[0]=42;a[1]=sdk.props.get("command")!;},
      write(a:Float64Array){keys.forEach((key,i)=>sdk.props.set(key,a[i]!));}
    })});
    const syncGear=vi.fn();
    const step=()=>stepWasmMods({aircraftId:"a",dtSeconds:.25,sdk,terrainMeters:null,
      cameraHeadingRad:-1.25,cameraHeadingValid:true,syncGear});
    step();
    expect(sdk.props.get("out")).toBe(-2.5);
    expect(syncGear).toHaveBeenCalledWith(true);
    sdk.props.set("command",NaN);
    expect(step).toThrow(/command/);
    expect(syncGear).toHaveBeenCalledTimes(1);
  });
  it("requires a reset after an interrupted property commit", async () => {
    vi.spyOn(flightLog,"error").mockImplementation(()=>{});
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(MINIMAL_ABI_V1_WASM)));
    registerWasmMod({baseUrl:"https://example.test/",manifest:{id:"signals",kind:"aircraft",
      wasm:{path:"test.wasm",readProperties:["a","b"],writeProperties:["x","y"]}}} as unknown as LoadedModRecord);
    await waitForWasmMods();
    const sdk=makeFakeSdk({a:1,b:2});
    const original=sdk.setPropertyValue;
    sdk.setPropertyValue=(name,value)=>{
      if(name==="y") throw new Error("Write refused");
      return original(name,value);
    };
    const step=()=>stepWasmMods({aircraftId:"a",dtSeconds:.1,sdk,terrainMeters:0});
    expect(step).toThrow("Write refused");
    sdk.setPropertyValue=original;
    expect(step).toThrow(/Reset required/);
    resetWasmMods();
    step();
    expect(sdk.props.get("y")).toBe(2.1);
  });
  it("contains a latched aircraft controller fault while the outer physics step continues", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(MINIMAL_ABI_V1_WASM)));
    registerWasmMod({ baseUrl: "https://example.test/", manifest: {
      id: "signals", kind: "aircraft",
      aircraft: { definitions: [{ id: "sample-craft" }] },
      wasm: { path: "test.wasm", readProperties: ["in/a"], writeProperties: ["out/a"] },
    } } as unknown as LoadedModRecord);
    await waitForWasmMods();

    const sdk = makeFakeSdk({ "in/a": Number.NaN, "simulation/sim-time-sec": 0 });
    const onFault = vi.fn(() => true);
    let physicsSteps = 0;
    const advanceWorld = (time: number) => {
      sdk.props.set("simulation/sim-time-sec", time);
      stepWasmMods({ aircraftId: "sample-craft", dtSeconds: 1 / 120, sdk, terrainMeters: 0, onFault });
      physicsSteps += 1;
    };

    expect(() => advanceWorld(0)).not.toThrow();
    expect(() => advanceWorld(1 / 120)).not.toThrow();
    expect(physicsSteps).toBe(2);
    expect(onFault).toHaveBeenCalledTimes(2);
    expect(onFault).toHaveBeenNthCalledWith(1, "signals", expect.stringContaining("in/a"));
    expect(onFault).toHaveBeenNthCalledWith(2, "signals", expect.stringContaining("in/a"));
  });
  it("logs consecutive budget faults once, blocks the third write and recovers on reset", async () => {
    const warn = vi.spyOn(flightLog, "warn").mockImplementation(() => {});
    const error = vi.spyOn(flightLog, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response(MINIMAL_ABI_V1_WASM)));
    registerWasmMod({
      baseUrl: "https://example.test/",
      manifest: {
        id: "signals", kind: "aircraft",
        wasm: { path: "test.wasm", readProperties: ["a", "b"], writeProperties: ["x", "y"] },
      },
    } as unknown as LoadedModRecord);
    await waitForWasmMods("a");
    const sdk = makeFakeSdk({ a: 1, b: 2 });
    const step = () => stepWasmMods({ aircraftId: "a", dtSeconds: .01, sdk, terrainMeters: 0 });
    let at = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => at += 3);
    step();
    step();
    sdk.props.set("a", 10);
    expect(step).toThrow(/disabled/);
    clock.mockRestore();
    expect(sdk.props.get("x")).toBe(2);
    expect(warn).toHaveBeenCalledExactlyOnceWith("wasm/signals", "WASM frame over budget",
      expect.objectContaining({ code: "BUDGET", elapsedMs: 3, strikes: 1 }));
    expect(error).toHaveBeenCalledExactlyOnceWith("wasm/signals", "WASM disabled",
      expect.objectContaining({ code: "DISABLED", elapsedMs: 3, strikes: 3 }));
    expect(getModHealth("a").map(row => row.code)).toEqual(["DISABLED", "BUDGET"]);
    resetWasmMods(sdk);
    step();
    expect(sdk.props.get("x")).toBe(20);
    expect(getModHealth("a")).toHaveLength(0);
  });
  it("reports budget strikes, resets consecutive count and refuses a disabled frame",async()=>{
    const durations=[2.01,1.99,2.1,2.1,2.1];
    const events:string[]=[];
    let calls=0;
    const r=await createWasmModRunner(MINIMAL_ABI_V1_WASM,{numInputs:2,numOutputs:2,
      now(){const n=calls++;return n%2?durations[n>>1]!:0;},
      onRunnerEvent:e=>events.push(e.kind+e.strikes)});
    for(let i=0;i<4;i++)r.step(.01,[1,2]);
    expect(()=>r.step(.01,[1,2])).toThrow(/disabled/);
    expect(events).toEqual(["budget1","budget1","budget2","budget3","disabled3"]);
    expect(()=>r.step(.01,[1,2])).toThrow(/disabled/);
  });
  it("reports a nonfinite result and bad buffer range before writing properties",async()=>{
    const events:string[]=[];
    const r=await createWasmModRunner(MINIMAL_ABI_V1_WASM,{numOutputs:2,onRunnerEvent:e=>events.push(e.kind)});
    expect(()=>r.step(.01,[Number.MAX_VALUE,0])).toThrow(/Non-finite/);
    expect(()=>r.step(.01,new Float64Array(9))).toThrow(/range/);
    expect(events).toEqual(["nonfinite","bounds"]);
  });
});
