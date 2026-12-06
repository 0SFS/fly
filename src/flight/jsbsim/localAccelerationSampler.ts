import type { JSBSimSdk, PropertyBatch } from "@felipegalind0/jsbsim";
import {
  compareLocalAccelerationToVelocityChange,
  createLocalAccelerationSampler,
  createVerticalAccelerationTelemetry,
  LOCAL_ACCELERATION_PROPERTIES,
  LOCAL_VELOCITY_NED_PROPERTIES,
  METERS_PER_FOOT,
  readLocalAcceleration,
  unavailableLocalAcceleration,
  type LocalAccelerationReading,
  type LocalAccelerationSample,
  type LocalAccelerationSampler,
  type LocalAccelerationSamplerOptions,
  type LocalAccelerationSamplerSdk,
  type LocalAccelerationVelocityComparison,
  type VerticalAccelerationTelemetry,
  type VerticalAccelerationTelemetryInput,
} from "@0sfs/g-forces/localAcceleration";

export {
  compareLocalAccelerationToVelocityChange,
  createLocalAccelerationSampler,
  createVerticalAccelerationTelemetry,
  LOCAL_ACCELERATION_PROPERTIES,
  LOCAL_VELOCITY_NED_PROPERTIES,
  readLocalAcceleration,
  unavailableLocalAcceleration,
  type LocalAccelerationReading,
  type LocalAccelerationSample,
  type LocalAccelerationSampler,
  type LocalAccelerationSamplerOptions,
  type LocalAccelerationSamplerSdk,
  type LocalAccelerationVelocityComparison,
  type VerticalAccelerationTelemetry,
  type VerticalAccelerationTelemetryInput,
};

export type JsbsimLocalAccelerationSdk = Pick<JSBSimSdk, "getPropertyValue">
  & Partial<Pick<JSBSimSdk, "createPropertyBatch" | "getPropertyCatalog">>;

/**
 * Integration-owner sampler port for `fly`: creates a single-batch JSBSim
 * physics-boundary sampler that reads `Nx`, `Ny`, `Nz`, Euler orientation, and
 * local gravity together at each accepted physics step.
 *
 * Step-order alignment (`FGFDMExec.h`): `ePropagate` integrates velocity using
 * `eAccelerations` from the prior step, and `eAuxiliary` exports `Nx`, `Ny`,
 * `Nz` from that same `vBodyAccel` before `eAccelerations` updates it for the
 * next step. Reading immediately after an accepted `sdk.run()` therefore aligns
 * directly with the velocity increment produced during that step.
 */
export function createJsbsimLocalAccelerationSampler(
  sdk: JsbsimLocalAccelerationSdk | LocalAccelerationSamplerSdk,
  options?: LocalAccelerationSamplerOptions,
): LocalAccelerationSampler {
  return createLocalAccelerationSampler(sdk, options);
}

/** One-shot validated JSBSim CG local-acceleration read at a physics boundary. */
export function readJsbsimLocalAcceleration(
  sdk: JsbsimLocalAccelerationSdk | LocalAccelerationSamplerSdk,
  options?: LocalAccelerationSamplerOptions,
): LocalAccelerationReading {
  return readLocalAcceleration(sdk, options);
}

export interface JsbsimLocalVelocitySampler {
  readonly properties: readonly (typeof LOCAL_VELOCITY_NED_PROPERTIES)[number][];
  /** Reads local NED velocity `[vNorth, vEast, vDown]` in m/s together, or `null` if unavailable/non-finite. */
  read(): readonly [north: number, east: number, down: number] | null;
  dispose(): void;
}

/**
 * Companion local NED velocity sampler for cross-checking CG local-acceleration
 * snapshots against `delta(v_NED) / dt` at accepted physics step boundaries.
 */
export function createJsbsimLocalVelocitySampler(
  sdk: JsbsimLocalAccelerationSdk,
): JsbsimLocalVelocitySampler {
  const buffer = new Float64Array(LOCAL_VELOCITY_NED_PROPERTIES.length);
  let batch: PropertyBatch | null = null;
  let missingCount = 0;
  let verified = false;
  let disposed = false;

  const bind = (): void => {
    if (batch) {
      try {
        batch.dispose();
      } catch {
        // Already disposed on model reload.
      }
      batch = null;
    }
    missingCount = 0;
    verified = false;
    if (typeof sdk.createPropertyBatch === "function") {
      try {
        batch = sdk.createPropertyBatch(LOCAL_VELOCITY_NED_PROPERTIES, { create: false });
        missingCount = batch.missing.length;
        verified = true;
        if (missingCount > 0) {
          batch.dispose();
          batch = null;
        }
      } catch {
        batch = null;
      }
    }
    if (!verified && typeof sdk.getPropertyCatalog === "function") {
      const catalog = new Set(
        sdk.getPropertyCatalog().map(entry =>
          entry.trim().replace(/\s+\([RW]+\)$/, "").replace(/^\/+/, "").replace(/\[0\]/g, ""),
        ),
      );
      missingCount = LOCAL_VELOCITY_NED_PROPERTIES.filter(path => !catalog.has(path)).length;
      verified = true;
    }
  };

  bind();

  return {
    properties: LOCAL_VELOCITY_NED_PROPERTIES,
    read(): readonly [north: number, east: number, down: number] | null {
      if (disposed) throw new Error("This local-velocity sampler has been disposed.");
      if (!verified || missingCount > 0) return null;
      if (batch) {
        try {
          batch.read(buffer);
        } catch {
          bind();
          if (!verified || missingCount > 0) return null;
          if (batch) (batch as PropertyBatch).read(buffer);
          else {
            for (let i = 0; i < LOCAL_VELOCITY_NED_PROPERTIES.length; i += 1) {
              buffer[i] = sdk.getPropertyValue(LOCAL_VELOCITY_NED_PROPERTIES[i]!);
            }
          }
        }
      } else {
        for (let i = 0; i < LOCAL_VELOCITY_NED_PROPERTIES.length; i += 1) {
          buffer[i] = sdk.getPropertyValue(LOCAL_VELOCITY_NED_PROPERTIES[i]!);
        }
      }
      if (!Number.isFinite(buffer[0]) || !Number.isFinite(buffer[1]) || !Number.isFinite(buffer[2])) {
        return null;
      }
      return [
        buffer[0]! * METERS_PER_FOOT,
        buffer[1]! * METERS_PER_FOOT,
        buffer[2]! * METERS_PER_FOOT,
      ];
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (batch) {
        try {
          batch.dispose();
        } catch {
          // Already disposed.
        }
        batch = null;
      }
    },
  };
}
