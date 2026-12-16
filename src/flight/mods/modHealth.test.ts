import { afterEach, describe, expect, it, vi } from "vitest";
import { flightLog } from "@0sfs/logging/flightLog";
import { validateWasmDiagnostics, type ModWasmEntry, type ModWasmFault } from "@0sfs/mods/schema";
import { getModHealth, ModMonitor, subscribeModHealth } from "./modHealth";
const fault: ModWasmFault = {
  bit: 31,
  code: "TEST",
  severity: "error",
  message: "Test fault",
  details: ["signal"],
  assertMs: 50,
  clearMs: 50,
};
const spec = { maskProperty: "flags", faults: [fault] };
const entry: ModWasmEntry = {
  path: "test",
  readProperties: ["value"],
  writeProperties: ["flags", "signal"],
  diagnostics: spec,
};
describe("diagnostic contract", () => {
  let m: ModMonitor;
  afterEach(() => {
    m?.dispose();
    vi.restoreAllMocks();
  });
  it("validates declared outputs and bit uniqueness", () => {
    validateWasmDiagnostics(entry);
    for (const bad of [
      { bit: -1 },
      { bit: 32 },
      { code: "bad" },
      { message: " " },
      { details: ["unwritten"] },
      { assertMs: -1 },
    ]) {
      expect(() =>
        validateWasmDiagnostics({ ...entry, diagnostics: { ...spec, faults: [{ ...fault, ...bad }] } }),
      ).toThrow();
    }
    expect(() =>
      validateWasmDiagnostics({ ...entry, diagnostics: { ...spec, faults: [fault, fault] } }),
    ).toThrow();
    expect(() => validateWasmDiagnostics({ ...entry, gearRequestProperty: "missing" })).toThrow();
  });
  it("debounces both edges including bit 31, scopes snapshots and logs live values once", () => {
    const err = vi.spyOn(flightLog, "error").mockImplementation(() => {});
    const info = vi.spyOn(flightLog, "info").mockImplementation(() => {});
    m = new ModMonitor("sample", new Set(["craft"]), spec, entry.writeProperties);
    m.reset();
    const listener = vi.fn(),
      off = subscribeModHealth(listener);
    let i = 0;
    const tick = (mask: number) => m.tick([mask, 5 + i++], i / 120, 1 / 120, "craft");
    for (let j = 0; j < 5; j++) tick(2 ** 31);
    expect(err).not.toHaveBeenCalled();
    tick(2 ** 31);
    expect(err).toHaveBeenCalledWith(
      "wasm/sample",
      "Test fault",
      expect.objectContaining({ bit: 31, detail: { signal: 10 } }),
    );
    expect(getModHealth("craft")[0]?.code).toBe("TEST");
    expect(getModHealth("craft")).toBe(getModHealth("craft"));
    expect(getModHealth("other")).toHaveLength(0);
    for (let j = 0; j < 1000; j++) tick(2 ** 31);
    expect(err).toHaveBeenCalledTimes(1);
    for (let j = 0; j < 5; j++) tick(0);
    expect(info).not.toHaveBeenCalled();
    tick(0);
    expect(info).toHaveBeenCalledTimes(1);
    expect(getModHealth("craft")).toHaveLength(0);
    expect(listener).toHaveBeenCalled();
    off();
    expect(() => tick(1.5)).toThrow();
    tick(4);
    expect(getModHealth("craft")[0]?.code).toBe("UNKNOWN_BIT_2");
    m.reset();
    expect(getModHealth("craft")).toHaveLength(0);
  });
  it("requires a full second of compliant frames before clearing a budget warning", () => {
    const warn = vi.spyOn(flightLog, "warn").mockImplementation(() => {});
    const info = vi.spyOn(flightLog, "info").mockImplementation(() => {});
    m = new ModMonitor("sample", null, undefined, []);
    m.reset();
    const over = (t: number) => {
      m.status("BUDGET", "Frame budget", "warn", t, { elapsedMs: 2.1 });
      m.tick([], t, 0.01, "a");
    };
    over(0);
    const previous = getModHealth("a");
    over(0.01);
    for (let i = 1; i < 100; i++) m.tick([], i * 0.01 + 10, 0.01, "a");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(getModHealth("a")[0]?.code).toBe("BUDGET");
    expect(previous[0]?.durationSec).toBe(0);
    expect(info).not.toHaveBeenCalled();
    m.tick([], 11, 0.01, "a");
    expect(info).toHaveBeenCalledTimes(1);
    expect(getModHealth("a")).toHaveLength(0);
  });
  it("protects host paths without requiring a diagnostics declaration", () => {
    const blank = { ...entry, diagnostics: undefined };
    validateWasmDiagnostics({ ...blank, readProperties: [], writeProperties: [] });
    for (const path of ["view/camera-heading-rad", "gear/command-sequence", "environment/terrain-valid"]) {
      expect(() => validateWasmDiagnostics({ ...blank, writeProperties: [path] })).toThrow(/ownership/);
      expect(() =>
        validateWasmDiagnostics({
          ...blank,
          readProperties: [path],
          parameters: [{ property: path, label: "Example", step: 1, min: 0, max: 1, default: 0 }],
        }),
      ).toThrow(/ownership/);
    }
    expect(() => validateWasmDiagnostics({ ...entry, gearRequestProperty: "flags" })).toThrow();
  });
  it("rejects unusable controls before creating a runner or displaying a slider", () => {
    const param = { property: "value", label: "Limit", step: 0.1, min: 1, max: 10, default: 4 };
    validateWasmDiagnostics({ ...entry, parameters: [param] });
    for (const change of [{ step: 0 }, { min: 11 }, { max: NaN }, { default: 11 }, { label: " " }]) {
      expect(() => validateWasmDiagnostics({ ...entry, parameters: [{ ...param, ...change }] })).toThrow(
        /parameter definition/,
      );
    }
    expect(() => validateWasmDiagnostics({ ...entry, parameters: [param, param] })).toThrow(/ownership/);
  });
  it("reports short chatter as one cooldown summary", () => {
    const warn = vi.spyOn(flightLog, "warn").mockImplementation(() => {});
    const info = vi.spyOn(flightLog, "info").mockImplementation(() => {});
    m = new ModMonitor(
      "sample",
      null,
      { ...spec, faults: [{ ...fault, bit: 0, severity: "warn", assertMs: 0, clearMs: 0 }] },
      entry.writeProperties,
    );
    m.reset();
    for (let i = 0; i < 40; i++) m.tick([i % 2, 9], i / 120, 1 / 120, "craft");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(getModHealth("craft")[0]?.code).toBe("TEST");
    m.tick([1, 10], 3, 1 / 120, "craft");
    expect(info).toHaveBeenCalledWith(
      "wasm/sample",
      "Repeated events",
      expect.objectContaining({ suppressed: 37 }),
    );
  });
});
