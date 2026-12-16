import { flightLog } from "@0sfs/logging/flightLog";
import type { ModWasmDiagnostics, ModWasmFault } from "@0sfs/mods";

export interface ModHealth {
  modId: string;
  code: string;
  severity: "error" | "warn" | "info";
  message: string;
  sinceSec: number;
  durationSec: number;
  detail: Record<string, number>;
}

const listeners = new Set<() => void>();
const snapshots = new Map<string, readonly ModHealth[]>();
const sources = new Set<ModMonitor>();
export function subscribeModHealth(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
function publish() {
  snapshots.clear();
  listeners.forEach((cb) => cb());
}
export function hasModDiagnostics(id: string): boolean {
  for (const source of sources) {
    if (source.hasDiagnostics && (!source.ids || source.ids.has(id))) return true;
  }
  return false;
}
export function getModHealth(id: string): readonly ModHealth[] {
  const old = snapshots.get(id);
  if (old) return old;
  const rows = [...sources].filter((s) => !s.ids || s.ids.has(id)).flatMap((s) => s.rows);
  rows.sort(
    (a, b) =>
      ({ error: 0, warn: 1, info: 2 })[a.severity] - { error: 0, warn: 1, info: 2 }[b.severity] ||
      a.modId.localeCompare(b.modId),
  );
  snapshots.set(id, rows);
  return rows;
}

interface Channel {
  spec: ModWasmFault;
  on: boolean;
  elapsed: number;
  since: number;
  last: number[];
  suppressed: number;
  peak: Record<string, number>;
}

/** Per-instance edge timers use simulation time, independent of render rate. */
export class ModMonitor {
  rows: ModHealth[] = [];
  private channels = new Map<number, Channel>();
  private nextRefresh = 0;
  private host = new Map<string, ModHealth>();
  private compliantTime = 0;
  private missedBudget = false;
  private readonly index = new Map<string, number>();
  private readonly source: string;
  readonly id: string;
  readonly ids: ReadonlySet<string> | null;
  private readonly spec?: ModWasmDiagnostics;
  get hasDiagnostics() {
    return this.spec !== undefined;
  }
  constructor(
    id: string,
    ids: ReadonlySet<string> | null,
    spec: ModWasmDiagnostics | undefined,
    writes: readonly string[],
  ) {
    this.id = id;
    this.ids = ids;
    this.spec = spec;
    this.source = "wasm/" + id;
    writes.forEach((path, i) => this.index.set(path, i));
    spec?.faults.forEach((f) => this.add(f));
    sources.add(this);
    this.status("LOADING", "Loading flight module", "info", 0);
  }
  private add(spec: ModWasmFault) {
    this.channels.set(spec.bit, {
      spec,
      on: false,
      elapsed: 0,
      since: 0,
      last: [-Infinity, -Infinity],
      suppressed: 0,
      peak: {},
    });
  }
  reset() {
    for (const c of this.channels.values()) {
      if (c.suppressed)
        flightLog.info(this.source, "Repeated events", { code: c.spec.code, suppressed: c.suppressed });
      c.elapsed = c.suppressed = 0;
      c.on = false;
      c.last.fill(-Infinity);
      c.peak = {};
    }
    this.host.clear();
    this.rows = [];
    this.compliantTime = 0;
    this.missedBudget = false;
    this.nextRefresh = 0;
    publish();
  }
  dispose() {
    sources.delete(this);
    this.reset();
  }
  status(
    code: string,
    message: string,
    severity: ModHealth["severity"],
    time: number,
    detail: Record<string, number> = {},
    context: { aircraftId?: string; path?: string; phase?: string } = {},
  ) {
    if (code === "BUDGET") {
      this.missedBudget = true;
      this.compliantTime = 0;
    }
    const existing = this.host.get(code);
    if (existing) {
      this.host.set(code, { ...existing, detail, durationSec: Math.max(0, time - existing.sinceSec) });
      return;
    }
    if (severity !== "info")
      flightLog[severity](this.source, message, {
        modId: this.id,
        code,
        simTimeSec: time,
        reason: message,
        ...context,
        ...detail,
      });
    if (severity !== "info") this.host.delete("LOADING");
    this.host.set(code, { modId: this.id, code, message, severity, sinceSec: time, durationSec: 0, detail });
    this.rows = [...this.rows.filter((r) => r.severity !== "info"), this.host.get(code)!];
    publish();
  }
  validateMask(out: ArrayLike<number>): number {
    const mask = this.spec ? out[this.index.get(this.spec.maskProperty)!]! : 0;
    if (!Number.isInteger(mask) || mask < 0 || mask > 0xffffffff)
      throw new Error("Invalid diagnostics mask: " + mask);
    return mask;
  }
  tick(out: ArrayLike<number>, time: number, dt: number, aircraftId: string, mask = this.validateMask(out)) {
    let changed = false;
    const clear = (code: string) => {
      const row = this.host.get(code);
      if (!row) return;
      this.host.delete(code);
      flightLog.info(this.source, row.message + " cleared", {
        code,
        modId: this.id,
        aircraftId,
        simTimeSec: time,
        durationSec: Math.max(0, time - row.sinceSec),
      });
      changed = true;
    };
    if (!this.missedBudget && this.host.has("BUDGET")) {
      this.compliantTime += dt;
      if (this.compliantTime + 1e-9 >= 1) clear("BUDGET");
    }
    this.missedBudget = false;
    if (this.host.size) {
      for (const code of ["FRAME", "STATUS", "TRAP", "BOUNDS", "NONFINITE"]) clear(code);
    }
    if (mask)
      for (let bit = 0; bit < 32; ++bit) {
        if ((mask >>> bit) & 1 && !this.channels.has(bit))
          this.add({
            bit,
            code: "UNKNOWN_BIT_" + bit,
            message: "Undeclared fault bit " + bit,
            severity: "error",
            assertMs: 0,
            clearMs: 0,
            details: [],
          });
      }
    const values = (f: ModWasmFault) => Object.fromEntries(f.details.map((p) => [p, out[this.index.get(p)!]!]));
    for (const [bit, c] of this.channels) {
      const active = !!((mask >>> bit) & 1),
        f = c.spec;
      c.elapsed = active === c.on ? 0 : c.elapsed + dt * 1000;
      if (c.on)
        for (const p of f.details) {
          c.peak[p] = Math.max(c.peak[p] ?? 0, Math.abs(out[this.index.get(p)!]!));
        }
      if (c.suppressed && time - Math.max(...c.last) >= 2) {
        flightLog.info(this.source, "Repeated events", {
          code: f.code,
          suppressed: c.suppressed,
          detail: values(f),
        });
        c.suppressed = 0;
      }
      if (active === c.on || c.elapsed + 1e-7 < (active ? f.assertMs : f.clearMs)) continue;
      changed = true;
      c.on = active;
      c.elapsed = 0;
      if (active) {
        c.since = time;
        c.peak = Object.create(null);
        for (const p of f.details) c.peak[p] = Math.abs(out[this.index.get(p)!]!);
      }
      const i = Number(active);
      if (time - c.last[i]! < 2) {
        c.suppressed++;
        continue;
      }
      c.last[i] = time;
      flightLog[active ? f.severity : "info"](this.source, active ? f.message : f.message + " cleared", {
        modId: this.id,
        aircraftId,
        simTimeSec: time,
        code: f.code,
        bit,
        mask,
        detail: values(f),
        durationSec: time - c.since,
        peak: active ? undefined : { ...c.peak },
        suppressed: c.suppressed,
      });
      c.suppressed = 0;
    }
    if (!changed && time < this.nextRefresh) return;
    this.nextRefresh = time + 0.2;
    const rows = [...this.host.values()].map((row) => ({ ...row, durationSec: Math.max(0, time - row.sinceSec) }));
    for (const c of this.channels.values())
      if (c.on) {
        const f = c.spec;
        rows.push({
          modId: this.id,
          code: f.code,
          message: f.message,
          severity: f.severity,
          sinceSec: c.since,
          durationSec: time - c.since,
          detail: values(f),
        });
      }
    if (!rows.length && !this.rows.length) return;
    this.rows = rows;
    publish();
  }
}
