import type { OsfsModManifest } from "@0sfs/mods/schema";
import type { AngleUnit, AreaUnit, InertiaUnit, LengthUnit, MassUnit, Quantity, Vector3Quantity } from "./units";

/**
 * Independent version metadata so aircraft airframe revisions, flight controllers,
 * and lab lessons evolve and validate on separate schedules.
 */
export interface IndependentVersionSet {
  readonly aircraftVersion: string;
  readonly controllerContractVersion: string;
  readonly lessonContractVersion: string;
  readonly sourceTemplateModId: string;
  readonly sourceTemplateAircraftId: string;
  readonly sourceTemplateVersion: string;
}

export interface SourceAssetDigest {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly originModId: string;
}

export interface AuthoringProvenance {
  readonly owner: string;
  readonly repository: string;
  readonly license: string;
  readonly authors: readonly string[];
  readonly derivedFrom: {
    readonly modId: string;
    readonly aircraftId: string;
    readonly repository: string;
    readonly license: string;
    readonly authors: readonly string[];
    readonly sourceAssetDigests: readonly SourceAssetDigest[];
  };
}

export interface PointMassEntry {
  readonly name: string;
  readonly weight: Quantity<MassUnit>;
  readonly location: Vector3Quantity<LengthUnit>;
}

export interface FuelTankEntry {
  readonly index: number;
  readonly capacity: Quantity<MassUnit>;
  readonly contents: Quantity<MassUnit>;
  readonly location: Vector3Quantity<LengthUnit>;
}

export interface InertiaTensorData {
  readonly ixx: Quantity<InertiaUnit>;
  readonly iyy: Quantity<InertiaUnit>;
  readonly izz: Quantity<InertiaUnit>;
  readonly ixy: Quantity<InertiaUnit>;
  readonly ixz: Quantity<InertiaUnit>;
  readonly iyz: Quantity<InertiaUnit>;
}

export interface CgEnvelope {
  readonly minX: Quantity<LengthUnit>;
  readonly maxX: Quantity<LengthUnit>;
  readonly note: string;
}

export interface MassBalanceData {
  readonly emptyWeight: Quantity<MassUnit>;
  readonly cg: Vector3Quantity<LengthUnit>;
  readonly inertia: InertiaTensorData;
  readonly pointMasses: readonly PointMassEntry[];
  readonly fuelTanks: readonly FuelTankEntry[];
  readonly cgEnvelope?: CgEnvelope;
}

export interface ContactGeometryEntry {
  readonly name: string;
  readonly type: string;
  readonly location: Vector3Quantity<LengthUnit>;
}

export interface ReferenceGeometryData {
  readonly wingArea: Quantity<AreaUnit>;
  readonly wingSpan: Quantity<LengthUnit>;
  readonly chord: Quantity<LengthUnit>;
  readonly htailArea: Quantity<AreaUnit>;
  readonly htailArm: Quantity<LengthUnit>;
  readonly vtailArea: Quantity<AreaUnit>;
  readonly vtailArm: Quantity<LengthUnit>;
  readonly aeroRp: Vector3Quantity<LengthUnit>;
  readonly eyePoint: Vector3Quantity<LengthUnit>;
  readonly vrp: Vector3Quantity<LengthUnit>;
  /** Ground contact stations read from the model for structural geometry preview only. */
  readonly contacts: readonly ContactGeometryEntry[];
}

export type AeroAxisName = "DRAG" | "SIDE" | "LIFT" | "ROLL" | "PITCH" | "YAW" | "FUNCTION";

export interface AeroTableRow {
  readonly rowKey: number;
  readonly values: readonly number[];
}

export interface AeroTableData {
  readonly axis: AeroAxisName;
  readonly name: string;
  readonly description: string;
  readonly rowVar: { readonly property: string; readonly unit: string };
  readonly colVar?: { readonly property: string; readonly unit: string };
  readonly colHeaders: readonly number[];
  readonly rows: readonly AeroTableRow[];
}

export interface AeroDerivativeData {
  readonly axis: Exclude<AeroAxisName, "FUNCTION">;
  readonly name: string;
  readonly description: string;
  readonly value: number;
  readonly unit: string;
  readonly dependentProperties: readonly string[];
}

/**
 * Authored aerodynamic dataset. Explicitly tagged and separated from geometric/visual preview.
 */
export interface AuthoredAerodynamicsData {
  readonly kind: "authored-aerodynamics";
  readonly alphaLimits: {
    readonly min: number;
    readonly max: number;
    readonly unit: AngleUnit;
  };
  readonly hysteresisLimits?: {
    readonly min: number;
    readonly max: number;
    readonly unit: AngleUnit;
  };
  readonly tables: readonly AeroTableData[];
  readonly derivatives: readonly AeroDerivativeData[];
}

export interface ActuatorTraverseSetting {
  readonly positionDeg: number;
  readonly timeSec: number;
}

export interface ActuatorChannelLinkage {
  readonly channel: string;
  readonly name: string;
  readonly kind: "aerosurface_scale" | "kinematic";
  readonly inputProperty: string;
  readonly outputProperty: string;
  readonly gain?: number;
  readonly rangeMin?: Quantity<AngleUnit>;
  readonly rangeMax?: Quantity<AngleUnit>;
  readonly traverse?: readonly ActuatorTraverseSetting[];
  readonly controllerPort?: string;
}

export interface ActuatorLinkageData {
  readonly channels: readonly ActuatorChannelLinkage[];
  readonly rudderSign: 1 | -1;
  readonly flapPosition: {
    readonly property: string;
    readonly fullTravelDeg: number;
  };
  readonly capabilities: readonly string[];
}

/**
 * Pure geometric/structural preview projection. Contains NO aerodynamic tables or coefficients.
 */
export interface GeometryPreviewData {
  readonly kind: "geometry-preview";
  readonly displayUnit: LengthUnit;
  readonly wingSpan: number;
  readonly chord: number;
  readonly wingAreaSqFt: number;
  readonly htailAreaSqFt: number;
  readonly htailArm: number;
  readonly vtailAreaSqFt: number;
  readonly vtailArm: number;
  readonly emptyCg: { readonly x: number; readonly y: number; readonly z: number };
  readonly loadedCg: { readonly x: number; readonly y: number; readonly z: number };
  readonly aeroRp: { readonly x: number; readonly y: number; readonly z: number };
  readonly eyePoint: { readonly x: number; readonly y: number; readonly z: number };
  readonly vrp: { readonly x: number; readonly y: number; readonly z: number };
  readonly emptyWeightLbs: number;
  readonly loadedWeightLbs: number;
  readonly staticMarginPercentMac: number | null;
  readonly cgEnvelope?: {
    readonly minX: number;
    readonly maxX: number;
    readonly withinEnvelope: boolean;
    readonly note: string;
  };
  readonly pointMasses: readonly {
    readonly name: string;
    readonly weightLbs: number;
    readonly x: number;
    readonly y: number;
    readonly z: number;
  }[];
  readonly fuelTanks: readonly {
    readonly index: number;
    readonly contentsLbs: number;
    readonly capacityLbs: number;
    readonly x: number;
    readonly y: number;
    readonly z: number;
  }[];
  readonly contacts: readonly {
    readonly name: string;
    readonly type: string;
    readonly x: number;
    readonly y: number;
    readonly z: number;
  }[];
  readonly visualLods: readonly {
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly triangles: number;
  }[];
}

export type BundleFileContent = string | Uint8Array;

export interface AircraftAuthoringProject {
  readonly schemaVersion: 1;
  readonly modId: string;
  readonly aircraftId: string;
  readonly familyId: string;
  readonly jsbsimModelName: string;
  readonly label: string;
  readonly summary: string;
  readonly versions: IndependentVersionSet;
  readonly provenance: AuthoringProvenance;
  readonly massBalance: MassBalanceData;
  readonly referenceGeometry: ReferenceGeometryData;
  readonly aerodynamics: AuthoredAerodynamicsData;
  readonly actuators: ActuatorLinkageData;
  /** Baseline manifest retained so untouched aircraft fields survive export/reimport verbatim. */
  readonly manifestTemplate: OsfsModManifest;
  /** Original JSBSim XML string preserved for surgical, comment-retaining updates. */
  readonly sourceXml: string;
  /** Preserved non-manifest public/ assets keyed by path relative to public/. */
  readonly sourceAssets: Readonly<Record<string, BundleFileContent>>;
  /** Optional mod-template-aircraft root scaffold files (package.json, scripts/validate-mod.mjs, etc.). */
  readonly scaffoldFiles?: Readonly<Record<string, string>>;
}

export interface AircraftModBundle {
  readonly manifest: OsfsModManifest;
  /** Every file under `public/`, keyed by path relative to `public/` (includes `0sfs-mod.json`). */
  readonly files: Readonly<Record<string, BundleFileContent>>;
  /** Repository-level files reused from `mod-template-aircraft` (e.g. `scripts/validate-mod.mjs`). */
  readonly scaffoldFiles?: Readonly<Record<string, string>>;
}

export type ValidationSeverity = "error" | "warning";

export type ValidationCode =
  | "INVALID_MANIFEST"
  | "MISSING_ASSET"
  | "INVALID_INERTIA"
  | "INCONSISTENT_UNITS"
  | "DUPLICATE_IDENTIFIER"
  | "INVALID_GEOMETRY"
  | "INVALID_AERODYNAMICS"
  | "INVALID_ACTUATOR"
  | "INVALID_PROVENANCE"
  | "CG_OUT_OF_ENVELOPE";

export interface ValidationIssue {
  readonly code: ValidationCode;
  readonly severity: ValidationSeverity;
  readonly path: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly manifestValid: boolean;
  readonly errors: readonly ValidationIssue[];
  readonly warnings: readonly ValidationIssue[];
}
