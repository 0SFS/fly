/**
 * Small deterministic thermodynamic helpers used by both the condensation
 * preview and the flight renderer. Inputs use SI units except relative
 * humidity, which is a 0..1 ratio.
 */

export interface CondensationAtmosphere {
  temperatureKelvin: number;
  pressurePascal: number;
  relativeHumidityWater: number;
}

export interface AerodynamicExpansion {
  pressureRatio: number;
  saturationRatio: number;
  thresholdRelativeHumidityWater: number;
  onset: number;
  localTemperatureKelvin: number;
  localVaporPressurePascal: number;
}

export interface ContrailEngineModel {
  waterEmissionIndexKgPerKgFuel: number;
  heatReleaseJPerKgFuel: number;
  propulsionEfficiency: number;
  effectiveHeatCapacityJPerKgK: number;
}

export interface ContrailFormation {
  mixingLineSlopePaPerKelvin: number;
  peakLiquidSaturationRatio: number;
  formation: number;
  persistenceEligible: boolean;
  relativeHumidityIce: number;
}

export function createAerodynamicExpansionResult(): AerodynamicExpansion {
  return { pressureRatio: Number.NaN, saturationRatio: 0, thresholdRelativeHumidityWater: Number.POSITIVE_INFINITY,
    onset: 0, localTemperatureKelvin: Number.NaN, localVaporPressurePascal: Number.NaN };
}

export function createContrailFormationResult(): ContrailFormation {
  return { mixingLineSlopePaPerKelvin: Number.NaN, peakLiquidSaturationRatio: 0,
    formation: 0, persistenceEligible: false, relativeHumidityIce: 0 };
}

export const WATER_VAPOR_MOLAR_MASS_RATIO = 0.62198;
export const DRY_AIR_HEAT_CAPACITY_J_PER_KG_K = 1004;
export const DRY_AIR_GAMMA = 1.4;
export const DEFAULT_CONTRAIL_ENGINE_MODEL: Readonly<ContrailEngineModel> = Object.freeze({
  waterEmissionIndexKgPerKgFuel: 1.23,
  heatReleaseJPerKgFuel: 43_000_000,
  propulsionEfficiency: 0.30,
  effectiveHeatCapacityJPerKgK: DRY_AIR_HEAT_CAPACITY_J_PER_KG_K,
});

const TABLE_MIN_K = 160;
const TABLE_MAX_K = 330;
const TABLE_STEP_K = 0.5;
const TABLE_LENGTH = (TABLE_MAX_K - TABLE_MIN_K) / TABLE_STEP_K + 1;
const WATER_SATURATION_PA = new Float64Array(TABLE_LENGTH);
const ICE_SATURATION_PA = new Float64Array(TABLE_LENGTH);

function waterSaturationPressureReference(temperatureKelvin: number): number {
  const logTemperature = Math.log(temperatureKelvin);
  const correction = Math.tanh(0.0415 * (temperatureKelvin - 218.8))
    * (53.878 - 1331.22 / temperatureKelvin - 9.44523 * logTemperature + 0.014025 * temperatureKelvin);
  return Math.exp(54.842763 - 6763.22 / temperatureKelvin - 4.210 * logTemperature
    + 0.000367 * temperatureKelvin + correction);
}

function iceSaturationPressureReference(temperatureKelvin: number): number {
  return Math.exp(9.550426 - 5723.265 / temperatureKelvin
    + 3.53068 * Math.log(temperatureKelvin) - 0.00728332 * temperatureKelvin);
}

for (let index = 0; index < TABLE_LENGTH; index++) {
  const temperatureKelvin = TABLE_MIN_K + index * TABLE_STEP_K;
  WATER_SATURATION_PA[index] = waterSaturationPressureReference(temperatureKelvin);
  ICE_SATURATION_PA[index] = iceSaturationPressureReference(temperatureKelvin);
}

function saturationLookup(table: Float64Array, temperatureKelvin: number): number {
  if (!Number.isFinite(temperatureKelvin) || temperatureKelvin < TABLE_MIN_K || temperatureKelvin > TABLE_MAX_K) return Number.NaN;
  const position = (temperatureKelvin - TABLE_MIN_K) / TABLE_STEP_K;
  const lower = Math.floor(position);
  if (lower >= TABLE_LENGTH - 1) return table[TABLE_LENGTH - 1];
  const fraction = position - lower;
  return table[lower] + (table[lower + 1] - table[lower]) * fraction;
}

/** Murphy–Koop (2005) saturation vapor pressure over liquid water, in Pa. */
export function saturationVaporPressureWaterPa(temperatureKelvin: number): number {
  return saturationLookup(WATER_SATURATION_PA, temperatureKelvin);
}

/** Murphy–Koop (2005) saturation vapor pressure over ice, in Pa. */
export function saturationVaporPressureIcePa(temperatureKelvin: number): number {
  return saturationLookup(ICE_SATURATION_PA, temperatureKelvin);
}

export function relativeHumidityIce(atmosphere: CondensationAtmosphere): number {
  const liquidSaturation = saturationVaporPressureWaterPa(atmosphere.temperatureKelvin);
  const iceSaturation = saturationVaporPressureIcePa(atmosphere.temperatureKelvin);
  if (!Number.isFinite(liquidSaturation) || !Number.isFinite(iceSaturation) || iceSaturation <= 0
    || !Number.isFinite(atmosphere.relativeHumidityWater)) return Number.NaN;
  return atmosphere.relativeHumidityWater * liquidSaturation / iceSaturation;
}

/**
 * Evaluate adiabatic expansion at a profile-provided local/ambient pressure
 * ratio. `onsetSoftness` is a saturation-ratio interval used only to create a
 * stable visual ramp. Zero preserves a binary thermodynamic threshold.
 */
export function evaluateAerodynamicExpansion(
  atmosphere: CondensationAtmosphere,
  pressureRatio: number,
  onsetSoftness = 0.08,
  result = createAerodynamicExpansionResult(),
): AerodynamicExpansion {
  const valid = Number.isFinite(atmosphere.temperatureKelvin)
    && atmosphere.temperatureKelvin >= TABLE_MIN_K && atmosphere.temperatureKelvin <= TABLE_MAX_K
    && Number.isFinite(atmosphere.pressurePascal) && atmosphere.pressurePascal > 0
    && Number.isFinite(atmosphere.relativeHumidityWater) && atmosphere.relativeHumidityWater >= 0
    && atmosphere.relativeHumidityWater <= 2
    && Number.isFinite(pressureRatio) && pressureRatio > 0 && pressureRatio <= 1.5;
  if (!valid) {
    result.pressureRatio = Number.NaN;
    result.saturationRatio = 0;
    result.thresholdRelativeHumidityWater = Number.POSITIVE_INFINITY;
    result.onset = 0;
    result.localTemperatureKelvin = Number.NaN;
    result.localVaporPressurePascal = Number.NaN;
    return result;
  }

  const ratio = Math.min(1.5, pressureRatio);
  const localTemperatureKelvin = atmosphere.temperatureKelvin * ratio ** ((DRY_AIR_GAMMA - 1) / DRY_AIR_GAMMA);
  const ambientVaporPressure = atmosphere.relativeHumidityWater * saturationVaporPressureWaterPa(atmosphere.temperatureKelvin);
  const localVaporPressurePascal = ambientVaporPressure * ratio;
  const localSaturationPressure = saturationVaporPressureWaterPa(localTemperatureKelvin);
  if (!Number.isFinite(localSaturationPressure) || localSaturationPressure <= 0) {
    result.pressureRatio = ratio;
    result.saturationRatio = 0;
    result.thresholdRelativeHumidityWater = Number.POSITIVE_INFINITY;
    result.onset = 0;
    result.localTemperatureKelvin = localTemperatureKelvin;
    result.localVaporPressurePascal = localVaporPressurePascal;
    return result;
  }
  const saturationRatio = localVaporPressurePascal / localSaturationPressure;
  const thresholdRelativeHumidityWater = localSaturationPressure
    / (ratio * saturationVaporPressureWaterPa(atmosphere.temperatureKelvin));
  const softness = Math.max(0, onsetSoftness);
  const onset = softness === 0 ? Number(saturationRatio >= 1)
    : smoothstep(1 - softness, 1 + softness, saturationRatio);
  result.pressureRatio = ratio;
  result.saturationRatio = saturationRatio;
  result.thresholdRelativeHumidityWater = thresholdRelativeHumidityWater;
  result.onset = onset;
  result.localTemperatureKelvin = localTemperatureKelvin;
  result.localVaporPressurePascal = localVaporPressurePascal;
  return result;
}

/** Schmidt–Appleman slope for the standard reduced exhaust mixing model. */
export function contrailMixingLineSlopePaPerKelvin(
  ambientPressurePascal: number,
  engine: ContrailEngineModel = DEFAULT_CONTRAIL_ENGINE_MODEL,
): number {
  if (!Number.isFinite(ambientPressurePascal) || ambientPressurePascal <= 0
    || !Number.isFinite(engine.waterEmissionIndexKgPerKgFuel) || engine.waterEmissionIndexKgPerKgFuel <= 0
    || !Number.isFinite(engine.heatReleaseJPerKgFuel) || engine.heatReleaseJPerKgFuel <= 0
    || !Number.isFinite(engine.propulsionEfficiency) || engine.propulsionEfficiency < 0 || engine.propulsionEfficiency >= 1
    || !Number.isFinite(engine.effectiveHeatCapacityJPerKgK) || engine.effectiveHeatCapacityJPerKgK <= 0) return Number.NaN;
  return engine.waterEmissionIndexKgPerKgFuel * engine.effectiveHeatCapacityJPerKgK * ambientPressurePascal
    / (WATER_VAPOR_MOLAR_MASS_RATIO * engine.heatReleaseJPerKgFuel * (1 - engine.propulsionEfficiency));
}

/**
 * Evaluate visible exhaust formation by scanning a small, fixed mixing-line
 * interval against the shared saturation table. This is intended for the
 * low-frequency effect update and graph preview, never the physics step.
 */
export function evaluateContrailFormation(
  atmosphere: CondensationAtmosphere,
  engine: ContrailEngineModel = DEFAULT_CONTRAIL_ENGINE_MODEL,
  formationSoftness = 0.08,
  result = createContrailFormationResult(),
): ContrailFormation {
  const slope = contrailMixingLineSlopePaPerKelvin(atmosphere.pressurePascal, engine);
  const ambientSaturation = saturationVaporPressureWaterPa(atmosphere.temperatureKelvin);
  const iceSaturation = saturationVaporPressureIcePa(atmosphere.temperatureKelvin);
  const valid = Number.isFinite(slope) && Number.isFinite(ambientSaturation) && ambientSaturation > 0
    && Number.isFinite(iceSaturation) && iceSaturation > 0
    && Number.isFinite(atmosphere.relativeHumidityWater) && atmosphere.relativeHumidityWater >= 0
    && atmosphere.relativeHumidityWater <= 2;
  if (!valid) {
    result.mixingLineSlopePaPerKelvin = slope;
    result.peakLiquidSaturationRatio = 0;
    result.formation = 0;
    result.persistenceEligible = false;
    result.relativeHumidityIce = 0;
    return result;
  }
  const vaporPressureAmbient = atmosphere.relativeHumidityWater * ambientSaturation;
  let peakLiquidSaturationRatio = vaporPressureAmbient / ambientSaturation;
  const endTemperature = Math.min(TABLE_MAX_K, atmosphere.temperatureKelvin + 120);
  const steps = 48;
  for (let step = 1; step <= steps; step++) {
    const temperature = atmosphere.temperatureKelvin
      + (endTemperature - atmosphere.temperatureKelvin) * step / steps;
    const saturation = saturationVaporPressureWaterPa(temperature);
    const mixedVaporPressure = vaporPressureAmbient + slope * (temperature - atmosphere.temperatureKelvin);
    if (saturation > 0) peakLiquidSaturationRatio = Math.max(peakLiquidSaturationRatio, mixedVaporPressure / saturation);
  }
  const softness = Math.max(0, formationSoftness);
  const formation = softness === 0 ? Number(peakLiquidSaturationRatio >= 1)
    : smoothstep(1 - softness, 1 + softness, peakLiquidSaturationRatio);
  const relativeHumidityIce = vaporPressureAmbient / iceSaturation;
  result.mixingLineSlopePaPerKelvin = slope;
  result.peakLiquidSaturationRatio = peakLiquidSaturationRatio;
  result.formation = formation;
  result.persistenceEligible = relativeHumidityIce >= 1;
  result.relativeHumidityIce = relativeHumidityIce;
  return result;
}

export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return Number(value >= edge1);
  const amount = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return amount * amount * (3 - 2 * amount);
}
