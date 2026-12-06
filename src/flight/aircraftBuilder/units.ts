/**
 * Explicit unit-tagged physical quantities for aircraft authoring.
 * Every mass, length, area, inertia, and angle value carries its unit so
 * conversions to/from JSBSim XML are explicit and inconsistent units fail validation.
 */

export const MASS_UNITS = ["LBS", "KG"] as const;
export type MassUnit = (typeof MASS_UNITS)[number];

export const LENGTH_UNITS = ["IN", "FT", "M"] as const;
export type LengthUnit = (typeof LENGTH_UNITS)[number];

export const AREA_UNITS = ["FT2", "M2"] as const;
export type AreaUnit = (typeof AREA_UNITS)[number];

export const INERTIA_UNITS = ["SLUG*FT2", "KG*M2"] as const;
export type InertiaUnit = (typeof INERTIA_UNITS)[number];

export const ANGLE_UNITS = ["DEG", "RAD"] as const;
export type AngleUnit = (typeof ANGLE_UNITS)[number];

export type UnitDimension = "mass" | "length" | "area" | "inertia" | "angle";

export type UnitByDimension = {
  mass: MassUnit;
  length: LengthUnit;
  area: AreaUnit;
  inertia: InertiaUnit;
  angle: AngleUnit;
};

export type AnyPhysicalUnit = MassUnit | LengthUnit | AreaUnit | InertiaUnit | AngleUnit;

export interface Quantity<U extends string = AnyPhysicalUnit> {
  readonly value: number;
  readonly unit: U;
}

export interface Vector3Quantity<U extends string = LengthUnit> {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly unit: U;
}

const UNITS_BY_DIMENSION: Readonly<Record<UnitDimension, readonly string[]>> = {
  mass: MASS_UNITS,
  length: LENGTH_UNITS,
  area: AREA_UNITS,
  inertia: INERTIA_UNITS,
  angle: ANGLE_UNITS,
};

/** Exact conversion factors into each dimension's JSBSim canonical base unit. */
const TO_BASE_FACTOR: Readonly<Record<AnyPhysicalUnit, number>> = {
  // Mass base: LBS
  LBS: 1,
  KG: 2.2046226218487757,
  // Length base: IN
  IN: 1,
  FT: 12,
  M: 39.37007874015748,
  // Area base: FT2
  FT2: 1,
  M2: 10.763910416709722,
  // Inertia base: SLUG*FT2
  "SLUG*FT2": 1,
  "KG*M2": 0.7375621492772656,
  // Angle base: RAD
  RAD: 1,
  DEG: Math.PI / 180,
};

export function normalizeUnitTag(raw: string | undefined | null): string {
  return (raw ?? "").trim().toUpperCase();
}

export function allowedUnitsFor(dimension: UnitDimension): readonly string[] {
  return UNITS_BY_DIMENSION[dimension];
}

export function isUnitForDimension<D extends UnitDimension>(
  dimension: D,
  unit: string,
): unit is UnitByDimension[D] {
  return UNITS_BY_DIMENSION[dimension].includes(unit);
}

export function dimensionOfUnit(unit: string): UnitDimension | null {
  for (const dimension of Object.keys(UNITS_BY_DIMENSION) as UnitDimension[]) {
    if (UNITS_BY_DIMENSION[dimension].includes(unit)) return dimension;
  }
  return null;
}

export function convertValue<D extends UnitDimension>(
  dimension: D,
  value: number,
  from: UnitByDimension[D],
  to: UnitByDimension[D],
): number {
  if (!isUnitForDimension(dimension, from)) {
    throw new Error(`Unit "${from}" is not valid for ${dimension} (expected ${UNITS_BY_DIMENSION[dimension].join(" or ")}).`);
  }
  if (!isUnitForDimension(dimension, to)) {
    throw new Error(`Target unit "${to}" is not valid for ${dimension} (expected ${UNITS_BY_DIMENSION[dimension].join(" or ")}).`);
  }
  if (from === to) return value;
  const inBase = value * TO_BASE_FACTOR[from];
  return inBase / TO_BASE_FACTOR[to];
}

export function convertQuantity<D extends UnitDimension>(
  dimension: D,
  quantity: Quantity<UnitByDimension[D]>,
  toUnit: UnitByDimension[D],
): Quantity<UnitByDimension[D]> {
  return {
    value: convertValue(dimension, quantity.value, quantity.unit, toUnit),
    unit: toUnit,
  };
}

export function convertVector3(
  vector: Vector3Quantity<LengthUnit>,
  toUnit: LengthUnit,
): Vector3Quantity<LengthUnit> {
  if (vector.unit === toUnit) return vector;
  return {
    x: convertValue("length", vector.x, vector.unit, toUnit),
    y: convertValue("length", vector.y, vector.unit, toUnit),
    z: convertValue("length", vector.z, vector.unit, toUnit),
    unit: toUnit,
  };
}

export function formatQuantity(quantity: Quantity<string>, decimals = 2): string {
  const num = Number.isFinite(quantity.value) ? quantity.value.toFixed(decimals) : String(quantity.value);
  return `${num} ${quantity.unit}`;
}
