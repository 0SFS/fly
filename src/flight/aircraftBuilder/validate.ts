import { AIRCRAFT_FAMILY_IDS, AIRCRAFT_IDS } from "@0sfs/aircraft/aircraftIds";
import { assertManifest } from "@0sfs/mods/schema";
import { parseJsbsimAircraftXml } from "./jsbsimXmlCodec";
import type {
  AircraftAuthoringProject,
  AircraftModBundle,
  BundleFileContent,
  ValidationCode,
  ValidationIssue,
  ValidationResult,
} from "./types";
import {
  allowedUnitsFor,
  convertValue,
  dimensionOfUnit,
  isUnitForDimension,
  type AngleUnit,
  type AreaUnit,
  type InertiaUnit,
  type LengthUnit,
  type MassUnit,
  type Quantity,
  type UnitDimension,
  type Vector3Quantity,
} from "./units";

const RESERVED_MOD_IDS = new Set([
  "0sfs/c172",
  "0sfs/sf-50",
  "0sfs/f-35b",
  "0sfs/learjet-60",
  "0sfs/r22",
  "0sfs/starship",
  "0sfs/mod-template-aircraft",
]);

const RESERVED_JSBSIM_MODELS = new Set([
  "c172p",
  "sf50",
  "F-35B-jsbsim",
  "F-35B-jsbsim-empirical",
  "dji-mini2",
  "dji-air2s",
]);

const IDENT_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const MODEL_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

export interface ValidateOptions {
  /** Existing aircraft IDs that a new/cloned aircraft must not duplicate. Default: built-in AIRCRAFT_IDS. */
  readonly existingAircraftIds?: readonly string[];
  /** Existing family IDs that a new/cloned family must not duplicate. Default: built-in AIRCRAFT_FAMILY_IDS. */
  readonly existingFamilyIds?: readonly string[];
  /** Existing mod IDs that a new/cloned mod must not duplicate. Default: built-in aircraft mod IDs. */
  readonly existingModIds?: readonly string[];
  /** Existing JSBSim model names that a new/cloned model must not duplicate. Default: built-in JSBSim models. */
  readonly existingModelNames?: readonly string[];
  /** Set true when validating an unmodified built-in template itself rather than a cloned/exported mod. */
  readonly allowBuiltinIds?: boolean;
}

function isSafeRelativePath(path: string): boolean {
  if (!path || path.trim() !== path) return false;
  if (path.startsWith("/") || path.includes("\\") || /^[a-z][a-z0-9+.-]*:/i.test(path)) return false;
  return !path.split("/").some(segment => segment === "" || segment === "." || segment === "..");
}

function fileByteLength(content: BundleFileContent | undefined): number {
  if (content === undefined) return 0;
  return typeof content === "string" ? content.length : content.byteLength;
}

function issueCollector() {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const addError = (code: ValidationCode, path: string, message: string): void => {
    errors.push({ code, severity: "error", path, message });
  };
  const addWarning = (code: ValidationCode, path: string, message: string): void => {
    warnings.push({ code, severity: "warning", path, message });
  };
  return { errors, warnings, addError, addWarning };
}

function checkUnit(
  addError: (code: ValidationCode, path: string, message: string) => void,
  dimension: UnitDimension,
  unit: string,
  path: string,
): boolean {
  if (isUnitForDimension(dimension, unit)) return true;
  const detected = dimensionOfUnit(unit);
  const expected = allowedUnitsFor(dimension).join(", ");
  if (detected) {
    addError(
      "INCONSISTENT_UNITS",
      path,
      `Unit "${unit}" is a ${detected} unit, but ${path} requires a ${dimension} unit (${expected}).`,
    );
  } else {
    addError(
      "INCONSISTENT_UNITS",
      path,
      `Unknown unit "${unit || "(empty)"}" for ${path}; expected ${dimension} unit (${expected}).`,
    );
  }
  return false;
}

function checkQuantity(
  addError: (code: ValidationCode, path: string, message: string) => void,
  dimension: UnitDimension,
  quantity: Quantity<string>,
  path: string,
): boolean {
  const unitOk = checkUnit(addError, dimension, quantity.unit, `${path}.unit`);
  if (!Number.isFinite(quantity.value)) {
    const code: ValidationCode = dimension === "inertia" || dimension === "mass" ? "INVALID_INERTIA" : "INVALID_GEOMETRY";
    addError(code, path, `${path} must be a finite number (got ${String(quantity.value)}).`);
    return false;
  }
  return unitOk;
}

function checkVector3(
  addError: (code: ValidationCode, path: string, message: string) => void,
  vector: Vector3Quantity<string>,
  path: string,
  code: ValidationCode,
): boolean {
  const unitOk = checkUnit(addError, "length", vector.unit, `${path}.unit`);
  let finiteOk = true;
  for (const axis of ["x", "y", "z"] as const) {
    if (!Number.isFinite(vector[axis])) {
      addError(code, `${path}.${axis}`, `${path}.${axis} must be finite (got ${String(vector[axis])}).`);
      finiteOk = false;
    }
  }
  return unitOk && finiteOk;
}

function validateMassBalanceAndInertia(
  massBalance: AircraftAuthoringProject["massBalance"],
  addError: (code: ValidationCode, path: string, message: string) => void,
  addWarning: (code: ValidationCode, path: string, message: string) => void,
): void {
  if (checkQuantity(addError, "mass", massBalance.emptyWeight, "massBalance.emptyWeight")) {
    const lbs = convertValue("mass", massBalance.emptyWeight.value, massBalance.emptyWeight.unit as MassUnit, "LBS");
    if (lbs <= 0) {
      addError("INVALID_INERTIA", "massBalance.emptyWeight", `Empty weight must be strictly positive (got ${lbs} LBS).`);
    }
  }

  const cgOk = checkVector3(addError, massBalance.cg, "massBalance.cg", "INVALID_INERTIA");
  if (cgOk && massBalance.cgEnvelope) {
    const env = massBalance.cgEnvelope;
    const minUnitOk = checkQuantity(addError, "length", env.minX, "massBalance.cgEnvelope.minX");
    const maxUnitOk = checkQuantity(addError, "length", env.maxX, "massBalance.cgEnvelope.maxX");
    if (minUnitOk && maxUnitOk) {
      const cgXIn = convertValue("length", massBalance.cg.x, massBalance.cg.unit as LengthUnit, "IN");
      const minIn = convertValue("length", env.minX.value, env.minX.unit as LengthUnit, "IN");
      const maxIn = convertValue("length", env.maxX.value, env.maxX.unit as LengthUnit, "IN");
      if (cgXIn < minIn || cgXIn > maxIn) {
        addWarning(
          "CG_OUT_OF_ENVELOPE",
          "massBalance.cg.x",
          `Empty CG x (${cgXIn.toFixed(2)} IN) is outside the reference envelope [${minIn.toFixed(2)}, ${maxIn.toFixed(2)}] IN (${env.note}).`,
        );
      }
    }
  }

  const inertia = massBalance.inertia;
  const entries = [
    ["ixx", inertia.ixx],
    ["iyy", inertia.iyy],
    ["izz", inertia.izz],
    ["ixy", inertia.ixy],
    ["ixz", inertia.ixz],
    ["iyz", inertia.iyz],
  ] as const;

  let allInertiaOk = true;
  const inertiaUnits = new Set<string>();
  for (const [key, q] of entries) {
    const ok = checkQuantity(addError, "inertia", q, `massBalance.inertia.${key}`);
    if (ok) inertiaUnits.add(q.unit);
    else allInertiaOk = false;
  }

  if (inertiaUnits.size > 1) {
    addError(
      "INCONSISTENT_UNITS",
      "massBalance.inertia",
      `Inertia tensor components mix incompatible units (${[...inertiaUnits].join(", ")}). Use one consistent inertia unit across ixx..iyz.`,
    );
  }

  if (allInertiaOk) {
    const toSlugFt2 = (q: Quantity<InertiaUnit>): number => convertValue("inertia", q.value, q.unit, "SLUG*FT2");
    const ixx = toSlugFt2(inertia.ixx);
    const iyy = toSlugFt2(inertia.iyy);
    const izz = toSlugFt2(inertia.izz);
    const ixy = toSlugFt2(inertia.ixy);
    const ixz = toSlugFt2(inertia.ixz);
    const iyz = toSlugFt2(inertia.iyz);

    if (ixx <= 0 || iyy <= 0 || izz <= 0) {
      addError(
        "INVALID_INERTIA",
        "massBalance.inertia",
        `Principal moments of inertia must all be > 0 (got Ixx=${ixx}, Iyy=${iyy}, Izz=${izz} SLUG*FT2).`,
      );
    } else {
      // Rigid-body triangle inequalities: sum of any two principal moments must exceed the third.
      if (ixx + iyy <= izz || iyy + izz <= ixx || izz + ixx <= iyy) {
        addError(
          "INVALID_INERTIA",
          "massBalance.inertia",
          `Inertia moments violate rigid-body triangle inequality (Ixx=${ixx.toFixed(2)}, Iyy=${iyy.toFixed(2)}, Izz=${izz.toFixed(2)} SLUG*FT2).`,
        );
      }

      // Sylvester's criterion for positive definiteness of the symmetric 3x3 inertia tensor.
      const minor2 = ixx * iyy - ixy * ixy;
      const det =
        ixx * (iyy * izz - iyz * iyz)
        + ixy * (-ixy * izz - ixz * iyz)
        - ixz * (ixy * iyz + ixz * iyy);
      if (minor2 <= 0 || det <= 0) {
        addError(
          "INVALID_INERTIA",
          "massBalance.inertia",
          `Inertia tensor is not positive definite (principal minor2=${minor2.toFixed(2)}, det=${det.toFixed(2)}). Check off-diagonal products Ixy/Ixz/Iyz.`,
        );
      }
    }
  }

  const seenPointMassNames = new Set<string>();
  for (let i = 0; i < massBalance.pointMasses.length; i += 1) {
    const pm = massBalance.pointMasses[i]!;
    const key = pm.name.trim().toLowerCase();
    if (!key) {
      addError("INVALID_INERTIA", `massBalance.pointMasses[${i}].name`, "Point mass must have a non-empty name.");
    } else if (seenPointMassNames.has(key)) {
      addError("DUPLICATE_IDENTIFIER", `massBalance.pointMasses[${i}].name`, `Duplicate point mass name "${pm.name}".`);
    } else {
      seenPointMassNames.add(key);
    }
    if (checkQuantity(addError, "mass", pm.weight, `massBalance.pointMasses[${i}].weight`)) {
      const lbs = convertValue("mass", pm.weight.value, pm.weight.unit as MassUnit, "LBS");
      if (lbs < 0) {
        addError("INVALID_INERTIA", `massBalance.pointMasses[${i}].weight`, `Point mass "${pm.name}" weight cannot be negative (got ${lbs} LBS).`);
      }
    }
    checkVector3(addError, pm.location, `massBalance.pointMasses[${i}].location`, "INVALID_INERTIA");
  }
}

function validateReferenceGeometry(
  geometry: AircraftAuthoringProject["referenceGeometry"],
  addError: (code: ValidationCode, path: string, message: string) => void,
): void {
  const areaOk = checkQuantity(addError, "area", geometry.wingArea, "referenceGeometry.wingArea");
  const spanOk = checkQuantity(addError, "length", geometry.wingSpan, "referenceGeometry.wingSpan");
  const chordOk = checkQuantity(addError, "length", geometry.chord, "referenceGeometry.chord");
  checkQuantity(addError, "area", geometry.htailArea, "referenceGeometry.htailArea");
  checkQuantity(addError, "length", geometry.htailArm, "referenceGeometry.htailArm");
  checkQuantity(addError, "area", geometry.vtailArea, "referenceGeometry.vtailArea");
  checkQuantity(addError, "length", geometry.vtailArm, "referenceGeometry.vtailArm");
  checkVector3(addError, geometry.aeroRp, "referenceGeometry.aeroRp", "INVALID_GEOMETRY");
  checkVector3(addError, geometry.eyePoint, "referenceGeometry.eyePoint", "INVALID_GEOMETRY");
  checkVector3(addError, geometry.vrp, "referenceGeometry.vrp", "INVALID_GEOMETRY");

  if (areaOk && convertValue("area", geometry.wingArea.value, geometry.wingArea.unit as AreaUnit, "FT2") <= 0) {
    addError("INVALID_GEOMETRY", "referenceGeometry.wingArea", "Wing area must be > 0.");
  }
  if (spanOk && convertValue("length", geometry.wingSpan.value, geometry.wingSpan.unit as LengthUnit, "FT") <= 0) {
    addError("INVALID_GEOMETRY", "referenceGeometry.wingSpan", "Wing span must be > 0.");
  }
  if (chordOk && convertValue("length", geometry.chord.value, geometry.chord.unit as LengthUnit, "FT") <= 0) {
    addError("INVALID_GEOMETRY", "referenceGeometry.chord", "Mean aerodynamic chord must be > 0.");
  }

  // Reject mixing metric/imperial between wingArea and wingSpan/chord so authored reference geometry stays coherent.
  if (areaOk && spanOk && chordOk) {
    const areaMetric = geometry.wingArea.unit === "M2";
    const spanMetric = geometry.wingSpan.unit === "M";
    const chordMetric = geometry.chord.unit === "M";
    if (areaMetric !== spanMetric || spanMetric !== chordMetric) {
      addError(
        "INCONSISTENT_UNITS",
        "referenceGeometry",
        `Reference wing geometry mixes metric and imperial units (wingArea=${geometry.wingArea.unit}, wingSpan=${geometry.wingSpan.unit}, chord=${geometry.chord.unit}).`,
      );
    }
  }
}

function validateAerodynamics(
  aero: AircraftAuthoringProject["aerodynamics"],
  addError: (code: ValidationCode, path: string, message: string) => void,
): void {
  const alphaUnitOk = checkUnit(addError, "angle", aero.alphaLimits.unit, "aerodynamics.alphaLimits.unit");
  if (!Number.isFinite(aero.alphaLimits.min) || !Number.isFinite(aero.alphaLimits.max)) {
    addError("INVALID_AERODYNAMICS", "aerodynamics.alphaLimits", "Alpha limits must be finite numbers.");
  } else if (alphaUnitOk && aero.alphaLimits.min >= aero.alphaLimits.max) {
    addError("INVALID_AERODYNAMICS", "aerodynamics.alphaLimits", `Alpha limit min (${aero.alphaLimits.min}) must be < max (${aero.alphaLimits.max}).`);
  }

  if (aero.hysteresisLimits) {
    const hUnitOk = checkUnit(addError, "angle", aero.hysteresisLimits.unit, "aerodynamics.hysteresisLimits.unit");
    if (!Number.isFinite(aero.hysteresisLimits.min) || !Number.isFinite(aero.hysteresisLimits.max)) {
      addError("INVALID_AERODYNAMICS", "aerodynamics.hysteresisLimits", "Hysteresis limits must be finite numbers.");
    } else if (hUnitOk && aero.hysteresisLimits.min >= aero.hysteresisLimits.max) {
      addError("INVALID_AERODYNAMICS", "aerodynamics.hysteresisLimits", "Hysteresis min must be < max.");
    }
  }

  const seenAeroNames = new Set<string>();
  for (const table of aero.tables) {
    if (seenAeroNames.has(table.name)) {
      addError("DUPLICATE_IDENTIFIER", `aerodynamics.tables.${table.name}`, `Duplicate aerodynamic function "${table.name}".`);
    }
    seenAeroNames.add(table.name);
    if (table.rows.length === 0) {
      addError("INVALID_AERODYNAMICS", `aerodynamics.tables.${table.name}`, `Aero table "${table.name}" has no rows.`);
      continue;
    }
    const expectedCols = table.colHeaders.length > 0 ? table.colHeaders.length : 1;
    for (let c = 1; c < table.colHeaders.length; c += 1) {
      if (!Number.isFinite(table.colHeaders[c]!) || table.colHeaders[c]! <= table.colHeaders[c - 1]!) {
        addError("INVALID_AERODYNAMICS", `aerodynamics.tables.${table.name}`, `Aero table "${table.name}" column headers must be strictly increasing finite numbers.`);
        break;
      }
    }
    for (let r = 0; r < table.rows.length; r += 1) {
      const row = table.rows[r]!;
      if (!Number.isFinite(row.rowKey)) {
        addError("INVALID_AERODYNAMICS", `aerodynamics.tables.${table.name}.rows[${r}]`, `Row key in "${table.name}" is not finite.`);
      } else if (r > 0 && row.rowKey <= table.rows[r - 1]!.rowKey) {
        addError("INVALID_AERODYNAMICS", `aerodynamics.tables.${table.name}.rows[${r}]`, `Row keys in "${table.name}" must be strictly increasing.`);
      }
      if (row.values.length !== expectedCols) {
        addError("INVALID_AERODYNAMICS", `aerodynamics.tables.${table.name}.rows[${r}]`, `Row ${r} in "${table.name}" has ${row.values.length} values; expected ${expectedCols}.`);
      }
      if (!row.values.every(Number.isFinite)) {
        addError("INVALID_AERODYNAMICS", `aerodynamics.tables.${table.name}.rows[${r}]`, `Aero table "${table.name}" row ${r} contains non-finite values.`);
      }
    }
  }

  for (const deriv of aero.derivatives) {
    if (seenAeroNames.has(deriv.name)) {
      addError("DUPLICATE_IDENTIFIER", `aerodynamics.derivatives.${deriv.name}`, `Duplicate aerodynamic derivative "${deriv.name}".`);
    }
    seenAeroNames.add(deriv.name);
    if (!Number.isFinite(deriv.value)) {
      addError("INVALID_AERODYNAMICS", `aerodynamics.derivatives.${deriv.name}`, `Aero derivative "${deriv.name}" must be finite.`);
    }
  }
}

function validateActuators(
  actuators: AircraftAuthoringProject["actuators"],
  addError: (code: ValidationCode, path: string, message: string) => void,
): void {
  const seenNames = new Set<string>();
  for (let i = 0; i < actuators.channels.length; i += 1) {
    const ch = actuators.channels[i]!;
    const key = `${ch.channel}:${ch.name}`.toLowerCase();
    if (seenNames.has(key)) {
      addError("DUPLICATE_IDENTIFIER", `actuators.channels[${i}]`, `Duplicate actuator linkage "${ch.channel} / ${ch.name}".`);
    }
    seenNames.add(key);
    if (!ch.inputProperty.trim() || !ch.outputProperty.trim()) {
      addError("INVALID_ACTUATOR", `actuators.channels[${i}]`, `Actuator "${ch.name}" needs both inputProperty and outputProperty.`);
    }
    if (ch.gain !== undefined && (!Number.isFinite(ch.gain) || ch.gain === 0)) {
      addError("INVALID_ACTUATOR", `actuators.channels[${i}].gain`, `Actuator "${ch.name}" gain must be finite and non-zero.`);
    }
    if (ch.rangeMin && ch.rangeMax) {
      const minOk = checkQuantity(addError, "angle", ch.rangeMin, `actuators.channels[${i}].rangeMin`);
      const maxOk = checkQuantity(addError, "angle", ch.rangeMax, `actuators.channels[${i}].rangeMax`);
      if (minOk && maxOk) {
        if (ch.rangeMin.unit !== ch.rangeMax.unit) {
          addError(
            "INCONSISTENT_UNITS",
            `actuators.channels[${i}]`,
            `Actuator "${ch.name}" mixes ${ch.rangeMin.unit} and ${ch.rangeMax.unit} between rangeMin and rangeMax.`,
          );
        } else {
          const minRad = convertValue("angle", ch.rangeMin.value, ch.rangeMin.unit as AngleUnit, "RAD");
          const maxRad = convertValue("angle", ch.rangeMax.value, ch.rangeMax.unit as AngleUnit, "RAD");
          if (minRad >= maxRad) {
            addError("INVALID_ACTUATOR", `actuators.channels[${i}]`, `Actuator "${ch.name}" rangeMin (${ch.rangeMin.value}) must be < rangeMax (${ch.rangeMax.value}).`);
          }
        }
      }
    }
  }
  if (actuators.rudderSign !== 1 && actuators.rudderSign !== -1) {
    addError("INVALID_ACTUATOR", "actuators.rudderSign", "rudderSign must be 1 or -1.");
  }
}

export function validateAuthoringProject(
  project: AircraftAuthoringProject,
  options: ValidateOptions = {},
): ValidationResult {
  const { errors, warnings, addError, addWarning } = issueCollector();

  const existingAircraft = new Set<string>(options.allowBuiltinIds ? [] : [...AIRCRAFT_IDS, ...(options.existingAircraftIds ?? [])]);
  const existingFamilies = new Set<string>(options.allowBuiltinIds ? [] : [...AIRCRAFT_FAMILY_IDS, ...(options.existingFamilyIds ?? [])]);
  const existingMods = new Set<string>(options.allowBuiltinIds ? [] : [...RESERVED_MOD_IDS, ...(options.existingModIds ?? [])]);
  const existingModels = new Set<string>(options.allowBuiltinIds ? [] : [...RESERVED_JSBSIM_MODELS, ...(options.existingModelNames ?? [])]);

  if (!project.modId.trim() || !project.modId.includes("/")) {
    addError("INVALID_MANIFEST", "modId", `Mod ID "${project.modId}" must have the form "owner/repo".`);
  } else if (existingMods.has(project.modId.toLowerCase())) {
    addError("DUPLICATE_IDENTIFIER", "modId", `Mod ID "${project.modId}" duplicates an existing or built-in mod ID.`);
  }

  if (!IDENT_PATTERN.test(project.aircraftId)) {
    addError("INVALID_MANIFEST", "aircraftId", `Aircraft ID "${project.aircraftId}" must match ${IDENT_PATTERN.source}.`);
  } else if (existingAircraft.has(project.aircraftId)) {
    addError("DUPLICATE_IDENTIFIER", "aircraftId", `Aircraft ID "${project.aircraftId}" duplicates an existing or built-in aircraft ID.`);
  }

  if (!IDENT_PATTERN.test(project.familyId)) {
    addError("INVALID_MANIFEST", "familyId", `Family ID "${project.familyId}" must match ${IDENT_PATTERN.source}.`);
  } else if (existingFamilies.has(project.familyId)) {
    addError("DUPLICATE_IDENTIFIER", "familyId", `Family ID "${project.familyId}" duplicates an existing or built-in aircraft family ID.`);
  }

  if (!MODEL_PATTERN.test(project.jsbsimModelName)) {
    addError("INVALID_MANIFEST", "jsbsimModelName", `JSBSim model name "${project.jsbsimModelName}" must match ${MODEL_PATTERN.source}.`);
  } else if (existingModels.has(project.jsbsimModelName)) {
    addError("DUPLICATE_IDENTIFIER", "jsbsimModelName", `JSBSim model name "${project.jsbsimModelName}" duplicates an existing or built-in JSBSim model.`);
  }

  // Provenance checks
  if (!project.provenance.owner.trim() || !project.provenance.repository.trim() || !project.provenance.license.trim()) {
    addError("INVALID_PROVENANCE", "provenance", "Provenance requires non-empty owner, repository, and license.");
  }
  if (!project.provenance.authors.length || project.provenance.authors.some(a => !a.trim())) {
    addError("INVALID_PROVENANCE", "provenance.authors", "Provenance requires at least one author.");
  }
  if (!project.provenance.derivedFrom.modId.trim() || !project.provenance.derivedFrom.license.trim()) {
    addError("INVALID_PROVENANCE", "provenance.derivedFrom", "Cloned aircraft must preserve upstream derivedFrom provenance.");
  }

  // Required template assets
  const definition = project.manifestTemplate.aircraft?.definitions[0] as {
    lods?: readonly { id?: string; path?: string }[];
  } | undefined;
  const family = project.manifestTemplate.aircraft?.family as {
    thumbnail?: { path?: string };
  } | undefined;
  const thumbPath = family?.thumbnail?.path;
  if (thumbPath && (!isSafeRelativePath(thumbPath) || fileByteLength(project.sourceAssets[thumbPath]) === 0)) {
    addError("MISSING_ASSET", `sourceAssets.${thumbPath}`, `Missing required thumbnail asset "${thumbPath}".`);
  }
  const seenLods = new Set<string>();
  for (const lod of definition?.lods ?? []) {
    if (lod.id) {
      if (seenLods.has(lod.id)) {
        addError("DUPLICATE_IDENTIFIER", `lods.${lod.id}`, `Duplicate LOD identifier "${lod.id}".`);
      }
      seenLods.add(lod.id);
    }
    if (lod.path && (!isSafeRelativePath(lod.path) || fileByteLength(project.sourceAssets[lod.path]) === 0)) {
      addError("MISSING_ASSET", `sourceAssets.${lod.path}`, `Missing required visual mesh LOD asset "${lod.path}".`);
    }
  }

  // Engine/thruster files referenced by XML must be present in sourceAssets
  const parsedXml = parseJsbsimAircraftXml(project.sourceXml);
  for (const engineFile of parsedXml.referencedEngines) {
    const expectedPath = `jsbsim-data/engine/${engineFile}.xml`;
    if (fileByteLength(project.sourceAssets[expectedPath]) === 0) {
      addError("MISSING_ASSET", expectedPath, `Aircraft XML references engine "${engineFile}", but "${expectedPath}" is missing from bundle assets.`);
    }
  }
  for (const thrusterFile of parsedXml.referencedThrusters) {
    const expectedPath = `jsbsim-data/engine/${thrusterFile}.xml`;
    if (fileByteLength(project.sourceAssets[expectedPath]) === 0) {
      addError("MISSING_ASSET", expectedPath, `Aircraft XML references thruster "${thrusterFile}", but "${expectedPath}" is missing from bundle assets.`);
    }
  }

  validateMassBalanceAndInertia(project.massBalance, addError, addWarning);
  validateReferenceGeometry(project.referenceGeometry, addError);
  validateAerodynamics(project.aerodynamics, addError);
  validateActuators(project.actuators, addError);

  return {
    valid: errors.length === 0,
    manifestValid: errors.every(issue => issue.code !== "INVALID_MANIFEST"),
    errors,
    warnings,
  };
}

/**
 * Validates an exported or imported AircraftModBundle against:
 * 1) the real `@0sfs/mods/schema` `assertManifest` validator,
 * 2) bundle asset completeness & path safety,
 * 3) duplicate identifiers inside the manifest and against built-in/existing IDs,
 * 4) physical inertia, unit consistency, reference geometry, aero tables, and actuators parsed from its JSBSim XML.
 */
export function validateAircraftModBundle(
  bundle: AircraftModBundle,
  options: ValidateOptions = {},
): ValidationResult {
  const { errors, warnings, addError, addWarning } = issueCollector();
  let manifestValid = true;

  try {
    assertManifest(bundle.manifest);
  } catch (error) {
    manifestValid = false;
    addError("INVALID_MANIFEST", "0sfs-mod.json", error instanceof Error ? error.message : String(error));
  }

  const manifest = bundle.manifest;
  if (manifest.kind !== "aircraft") {
    manifestValid = false;
    addError("INVALID_MANIFEST", "0sfs-mod.json.kind", `Expected aircraft mod kind, got "${String(manifest.kind)}".`);
  }
  if (!manifest.aircraft) {
    manifestValid = false;
    addError("INVALID_MANIFEST", "0sfs-mod.json.aircraft", "Aircraft mod manifest is missing its aircraft contribution.");
    return { valid: false, manifestValid, errors, warnings };
  }

  if (fileByteLength(bundle.files["0sfs-mod.json"]) === 0) {
    addError("MISSING_ASSET", "0sfs-mod.json", "Bundle is missing public/0sfs-mod.json.");
  }

  const existingAircraft = new Set<string>(options.allowBuiltinIds ? [] : [...AIRCRAFT_IDS, ...(options.existingAircraftIds ?? [])]);
  const existingFamilies = new Set<string>(options.allowBuiltinIds ? [] : [...AIRCRAFT_FAMILY_IDS, ...(options.existingFamilyIds ?? [])]);
  const existingMods = new Set<string>(options.allowBuiltinIds ? [] : [...RESERVED_MOD_IDS, ...(options.existingModIds ?? [])]);
  const existingModels = new Set<string>(options.allowBuiltinIds ? [] : [...RESERVED_JSBSIM_MODELS, ...(options.existingModelNames ?? [])]);

  if (existingMods.has(manifest.id.toLowerCase())) {
    addError("DUPLICATE_IDENTIFIER", "0sfs-mod.json.id", `Mod ID "${manifest.id}" duplicates an existing or built-in mod ID.`);
  }

  const family = manifest.aircraft.family as {
    id?: string;
    defaultAircraftId?: string;
    thumbnail?: { path?: string };
    variants?: readonly { id?: string; aircraftId?: string }[];
  };
  if (!family?.id || typeof family.id !== "string") {
    manifestValid = false;
    addError("INVALID_MANIFEST", "aircraft.family.id", "Aircraft family requires a string id.");
  } else if (existingFamilies.has(family.id)) {
    addError("DUPLICATE_IDENTIFIER", "aircraft.family.id", `Family ID "${family.id}" duplicates an existing or built-in family ID.`);
  }

  const seenVariantIds = new Set<string>();
  const seenVariantAircraftIds = new Set<string>();
  for (const variant of family?.variants ?? []) {
    if (!variant.id || seenVariantIds.has(variant.id)) {
      addError("DUPLICATE_IDENTIFIER", `aircraft.family.variants.${String(variant.id)}`, `Duplicate or empty variant ID "${String(variant.id)}".`);
    } else {
      seenVariantIds.add(variant.id);
    }
    if (!variant.aircraftId || seenVariantAircraftIds.has(variant.aircraftId)) {
      addError("DUPLICATE_IDENTIFIER", `aircraft.family.variants.${String(variant.aircraftId)}`, `Duplicate or empty variant aircraftId "${String(variant.aircraftId)}".`);
    } else {
      seenVariantAircraftIds.add(variant.aircraftId);
    }
  }

  const thumbPath = family?.thumbnail?.path;
  if (thumbPath) {
    if (!isSafeRelativePath(thumbPath)) {
      addError("MISSING_ASSET", thumbPath, `Unsafe thumbnail path "${thumbPath}".`);
    } else if (fileByteLength(bundle.files[thumbPath]) === 0) {
      addError("MISSING_ASSET", thumbPath, `Missing thumbnail asset "${thumbPath}" in bundle.`);
    }
  }

  const definitions = manifest.aircraft.definitions as readonly {
    id?: string;
    familyId?: string;
    lods?: readonly { id?: string; path?: string }[];
  }[];
  if (!Array.isArray(definitions) || definitions.length === 0) {
    manifestValid = false;
    addError("INVALID_MANIFEST", "aircraft.definitions", "Aircraft mod must declare at least one aircraft definition.");
  }

  const seenAircraftIds = new Set<string>();
  for (const def of definitions ?? []) {
    if (!def?.id || typeof def.id !== "string") {
      manifestValid = false;
      addError("INVALID_MANIFEST", "aircraft.definitions", "Each aircraft definition requires a string id.");
      continue;
    }
    if (seenAircraftIds.has(def.id)) {
      addError("DUPLICATE_IDENTIFIER", `aircraft.definitions.${def.id}`, `Duplicate aircraft definition ID "${def.id}".`);
    }
    seenAircraftIds.add(def.id);
    if (existingAircraft.has(def.id)) {
      addError("DUPLICATE_IDENTIFIER", `aircraft.definitions.${def.id}`, `Aircraft ID "${def.id}" duplicates an existing or built-in aircraft ID.`);
    }
    if (!manifest.aircraft.fdmProfiles[def.id]) {
      manifestValid = false;
      addError("INVALID_MANIFEST", `aircraft.fdmProfiles.${def.id}`, `Missing fdmProfile for aircraft "${def.id}".`);
    }
    const seenLodIds = new Set<string>();
    for (const lod of def.lods ?? []) {
      if (!lod.id || seenLodIds.has(lod.id)) {
        addError("DUPLICATE_IDENTIFIER", `aircraft.definitions.${def.id}.lods.${String(lod.id)}`, `Duplicate or missing LOD id "${String(lod.id)}" on "${def.id}".`);
      } else {
        seenLodIds.add(lod.id);
      }
      if (lod.path) {
        if (!isSafeRelativePath(lod.path)) {
          addError("MISSING_ASSET", lod.path, `Unsafe LOD asset path "${lod.path}".`);
        } else if (fileByteLength(bundle.files[lod.path]) === 0) {
          addError("MISSING_ASSET", lod.path, `Missing visual LOD asset "${lod.path}" in bundle.`);
        }
      }
    }
  }

  // Provenance notice files
  for (const notice of manifest.provenance?.noticeFiles ?? []) {
    if (!isSafeRelativePath(notice) || fileByteLength(bundle.files[notice]) === 0) {
      addError("MISSING_ASSET", notice, `Missing provenance notice file "${notice}" in bundle.`);
    }
  }

  // JSBSim files completeness and uniqueness
  const jsbsimFiles = manifest.jsbsimFiles ?? [];
  if (jsbsimFiles.length === 0) {
    addError("MISSING_ASSET", "jsbsimFiles", "Aircraft mod must list its jsbsimFiles.");
  }
  const seenJsbsim = new Set<string>();
  for (const rel of jsbsimFiles) {
    if (!isSafeRelativePath(rel)) {
      addError("MISSING_ASSET", `jsbsim-data/${rel}`, `Invalid JSBSim asset path "${rel}".`);
      continue;
    }
    if (seenJsbsim.has(rel)) {
      addError("DUPLICATE_IDENTIFIER", `jsbsimFiles.${rel}`, `Duplicate jsbsimFiles entry "${rel}".`);
    }
    seenJsbsim.add(rel);
    const fullPath = `jsbsim-data/${rel}`;
    if (fileByteLength(bundle.files[fullPath]) === 0) {
      addError("MISSING_ASSET", fullPath, `Missing JSBSim asset "${fullPath}" declared in manifest.jsbsimFiles.`);
    }
  }

  // Validate each FDM profile and its JSBSim XML model
  for (const [aircraftId, rawProfile] of Object.entries(manifest.aircraft.fdmProfiles)) {
    const profile = rawProfile as {
      model?: string;
      rudderSign?: number;
      flapPosition?: { property?: string; fullTravel?: number };
      dataSource?: { kind?: string; modId?: string };
    };
    if (!profile.model || typeof profile.model !== "string") {
      addError("INVALID_MANIFEST", `aircraft.fdmProfiles.${aircraftId}.model`, `fdmProfile "${aircraftId}" requires a model name.`);
      continue;
    }
    if (existingModels.has(profile.model)) {
      addError("DUPLICATE_IDENTIFIER", `aircraft.fdmProfiles.${aircraftId}.model`, `JSBSim model "${profile.model}" duplicates an existing or built-in model.`);
    }
    if (!options.allowBuiltinIds) {
      if (profile.dataSource?.kind !== "mod" || profile.dataSource.modId !== manifest.id) {
        addError(
          "INVALID_MANIFEST",
          `aircraft.fdmProfiles.${aircraftId}.dataSource`,
          `Dynamic aircraft mod "${aircraftId}" must set dataSource { kind: "mod", modId: "${manifest.id}" } so createJsbsimRuntime hydrates it from the mod.`,
        );
      }
    }

    const xmlRel = `aircraft/${profile.model}/${profile.model}.xml`;
    if (!seenJsbsim.has(xmlRel)) {
      addError("MISSING_ASSET", `jsbsim-data/${xmlRel}`, `Main JSBSim aircraft XML "${xmlRel}" is not listed in manifest.jsbsimFiles.`);
    }
    const xmlContent = bundle.files[`jsbsim-data/${xmlRel}`];
    if (typeof xmlContent !== "string" || xmlContent.trim().length === 0) {
      addError("MISSING_ASSET", `jsbsim-data/${xmlRel}`, `Missing JSBSim aircraft XML file "jsbsim-data/${xmlRel}".`);
      continue;
    }

    const parsed = parseJsbsimAircraftXml(xmlContent);
    for (const issue of parsed.xmlUnitIssues) {
      addError("INCONSISTENT_UNITS", issue.path, `Invalid empty unit attribute "${issue.rawUnit}" in JSBSim XML.`);
    }
    for (const engine of parsed.referencedEngines) {
      const engRel = `engine/${engine}.xml`;
      if (!seenJsbsim.has(engRel) || fileByteLength(bundle.files[`jsbsim-data/${engRel}`]) === 0) {
        addError("MISSING_ASSET", `jsbsim-data/${engRel}`, `Aircraft XML references engine "${engine}", but "${engRel}" is missing from jsbsimFiles/bundle.`);
      }
    }
    for (const thruster of parsed.referencedThrusters) {
      const thrRel = `engine/${thruster}.xml`;
      if (!seenJsbsim.has(thrRel) || fileByteLength(bundle.files[`jsbsim-data/${thrRel}`]) === 0) {
        addError("MISSING_ASSET", `jsbsim-data/${thrRel}`, `Aircraft XML references thruster "${thruster}", but "${thrRel}" is missing from jsbsimFiles/bundle.`);
      }
    }

    validateMassBalanceAndInertia(parsed.massBalance, addError, addWarning);
    validateReferenceGeometry(parsed.referenceGeometry, addError);
    validateAerodynamics(parsed.aerodynamics, addError);
    validateActuators(
      {
        channels: parsed.actuatorChannels,
        rudderSign: (profile.rudderSign === 1 ? 1 : profile.rudderSign === -1 ? -1 : 0) as 1 | -1,
        flapPosition: {
          property: profile.flapPosition?.property ?? "fcs/flap-pos-deg",
          fullTravelDeg: profile.flapPosition?.fullTravel ?? 30,
        },
        capabilities: [],
      },
      addError,
    );
  }

  return {
    valid: errors.length === 0,
    manifestValid,
    errors,
    warnings,
  };
}
