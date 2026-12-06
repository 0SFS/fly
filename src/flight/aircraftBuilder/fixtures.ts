import type { CloneTemplateOptions } from "./builder";
import { updateMassBalance } from "./builder";
import type { FlightSmokeScenario } from "./loaderSession";
import type { AircraftAuthoringProject, AircraftModBundle } from "./types";

/**
 * Default clone options for the C172P civilian training template acceptance flow.
 * Uses a distinct mod ID, aircraft ID, family ID, and JSBSim model name so it
 * never collides with built-in `cessna-172` / `c172p`.
 */
export const DEFAULT_C172_CLONE_OPTIONS: CloneTemplateOptions = {
  modId: "0sfs/c172-trainer-aft-cg",
  aircraftId: "c172-trainer-aft-cg",
  familyId: "c172-trainer-aft-cg",
  jsbsimModelName: "c172p_trainer_aft_cg",
  label: "Cessna 172 Trainer (Aft CG)",
  summary: "Cloned C172P training aircraft with shifted longitudinal CG for isolated builder verification.",
  owner: "0SFS",
  repository: "https://github.com/0SFS/c172-trainer-aft-cg",
  authors: ["0SFS contributors"],
  aircraftVersion: "0.1.0",
  controllerContractVersion: "1.0.0",
  lessonContractVersion: "1.0.0",
};

/** Aft-CG shift within C172P's normal category envelope (41.0 IN -> 44.5 IN). */
export const ACCEPTANCE_CG_X_IN = 44.5;

/** Repeatable 60 Hz flight smoke test scenario shared between baseline and cloned aircraft. */
export const ACCEPTANCE_FLIGHT_SMOKE_SCENARIO: FlightSmokeScenario = {
  id: "c172-builder-smoke-v1",
  version: "1.0.0",
  physicsHz: 60,
  durationSec: 3.0,
  latDeg: 44.88,
  lonDeg: -93.22,
  altFt: 5000,
  headingDeg: 90,
  airspeedKts: 100,
  throttleNorm: 0.65,
  aileronPulse: {
    startSec: 1.0,
    endSec: 1.5,
    cmdNorm: 0.25,
  },
};

export function applyAcceptanceCgEdit(project: AircraftAuthoringProject): AircraftAuthoringProject {
  return updateMassBalance(project, {
    cg: {
      ...project.massBalance.cg,
      x: ACCEPTANCE_CG_X_IN,
      unit: "IN",
    },
  });
}

/** Negative fixture: drops a required asset (thumbnail, LOD, or engine XML) from a bundle. */
export function makeMissingAssetBundle(bundle: AircraftModBundle, pathToDrop: string): AircraftModBundle {
  const files = { ...bundle.files };
  delete files[pathToDrop];
  return { ...bundle, files };
}

/** Negative fixture: violates rigid-body triangle inequality on inertia moments. */
export function makeTriangleInequalityInvalidInertiaProject(project: AircraftAuthoringProject): AircraftAuthoringProject {
  return updateMassBalance(project, {
    inertia: {
      ...project.massBalance.inertia,
      ixx: { value: 200, unit: "SLUG*FT2" },
      iyy: { value: 300, unit: "SLUG*FT2" },
      izz: { value: 900, unit: "SLUG*FT2" },
    },
  });
}

/** Negative fixture: violates positive-definiteness via oversized off-diagonal product of inertia. */
export function makeNonPositiveDefiniteInertiaProject(project: AircraftAuthoringProject): AircraftAuthoringProject {
  return updateMassBalance(project, {
    inertia: {
      ...project.massBalance.inertia,
      ixy: { value: 1500, unit: "SLUG*FT2" },
    },
  });
}

/** Negative fixture: supplies an inconsistent unit (length unit on emptyWeight, or mixed metric/imperial geometry). */
export function makeInconsistentUnitsProject(project: AircraftAuthoringProject): AircraftAuthoringProject {
  return {
    ...project,
    massBalance: {
      ...project.massBalance,
      emptyWeight: { value: 1500, unit: "FT" as never },
      inertia: {
        ...project.massBalance.inertia,
        iyy: { value: 1346, unit: "KG*M2" },
      },
    },
    referenceGeometry: {
      ...project.referenceGeometry,
      wingArea: { value: 16.16, unit: "M2" },
    },
  };
}

/** Negative fixture: duplicates built-in aircraft ID, model name, and point mass names. */
export function makeDuplicateIdentifiersProject(project: AircraftAuthoringProject): AircraftAuthoringProject {
  return {
    ...project,
    modId: "0sfs/c172",
    aircraftId: "cessna-172",
    familyId: "cessna-172",
    jsbsimModelName: "c172p",
    massBalance: {
      ...project.massBalance,
      pointMasses: [
        ...project.massBalance.pointMasses,
        ...(project.massBalance.pointMasses[0] ? [project.massBalance.pointMasses[0]] : []),
      ],
    },
  };
}
