import { FOSS_EARTH_PARAMETERS, VIEWPOINT_SURFACE_LIGHTING_CHOICE, type DeviceContext, type SettingsRegistry } from "foss-earth/settings";

/**
 * The flight's own choices about FOSS Earth's sky. A globe always lights its
 * planet by each point's own Sun; a low flight sees only the ground near the
 * aircraft, where one factor for all imagery is right and cheaper, so the
 * flight offers that as a choice of its own, and makes it the default only
 * where the device is too slow for the other.
 *
 * Flights also meter low-altitude exposure against the zero-ellipsoid surface
 * reference below the viewpoint (`sky.exposure.meterPolicy = "terrestrial"`)
 * so ground brightness stays steady during climbs and descents while retaining
 * the calibrated 20–100 km orbital ground blend. Validated desktop WebGPU and
 * WebGL 2 tiers enable finite-path aerial perspective by default, while slower,
 * WebGL 1, XR and unvalidated touch/mobile tiers keep aerial perspective off
 * with terrestrial metering active.
 *
 * The time is FOSS Earth's default, a set time: 16:20 solar time on
 * 2026-04-20 over Minneapolis, where the flight starts and is tested, when
 * the Sun lines up with the shadows in Google's 3D Tiles. Once the flight
 * shows live data, such as weather or ADS-B traffic, a set time would put
 * that data under the wrong Sun: the flight should then make Now its default
 * (`settings.setHostDefault("sky.time.mode", "now", …)`), which is how it
 * behaved before.
 */

/** Enables Flight's terrestrial exposure metering reference (zero ellipsoid height below the viewpoint). */
export function applyFlightSkyDefaults(settings: SettingsRegistry): void {
  settings.setHostDefault(
    "sky.exposure.meterPolicy",
    "terrestrial",
    "a flight meters terrestrial exposure at zero ellipsoid height below the viewpoint so ground brightness stays steady during climbs and descents",
  );
}

/** Adds "As at the viewpoint" to Sky → Ground → Map imagery, after FOSS Earth's own choices. */
export function offerViewpointSurfaceLighting(settings: SettingsRegistry): void {
  const own = FOSS_EARTH_PARAMETERS.find(spec => spec.id === "sky.surface.lighting")?.choices ?? [];
  settings.setChoices("sky.surface.lighting", [...own, VIEWPOINT_SURFACE_LIGHTING_CHOICE]);
}

/**
 * Why a device counts as very slow for the sky, from what it reports of
 * itself and never from its name: a WebGL 1 renderer, 2 GiB of memory or
 * less, or two processor threads or fewer. Null for any other device.
 */
export function verySlowDeviceReason(context: Pick<DeviceContext, "rendererMode" | "deviceMemoryGiB" | "hardwareConcurrency">): string | null {
  if (context.rendererMode === "webgl") return "its WebGL 1 renderer";
  if (context.deviceMemoryGiB !== null && context.deviceMemoryGiB <= 2) return `its ${context.deviceMemoryGiB} GiB of memory`;
  if (context.hardwareConcurrency !== null && context.hardwareConcurrency <= 2) return `its ${context.hardwareConcurrency} processor threads`;
  return null;
}

/**
 * Why a device falls back to aerial perspective Off by default: WebGL 1 or
 * unverified renderer, a very slow device, or an unvalidated touch/mobile tier.
 * Null when the device is on a validated desktop WebGPU or WebGL 2 tier.
 */
export function aerialPerspectiveFallbackReason(
  context: Pick<DeviceContext, "rendererMode" | "deviceMemoryGiB" | "hardwareConcurrency" | "touch">,
): string | null {
  if (context.rendererMode !== "webgpu" && context.rendererMode !== "webgl2") {
    return context.rendererMode === "webgl" ? "its WebGL 1 renderer" : "its renderer tier is not validated";
  }
  const slow = verySlowDeviceReason(context);
  if (slow) return slow;
  if (context.touch) return "touch/mobile tier is unvalidated";
  return null;
}

/**
 * On a very slow device, unless the user chose otherwise: map imagery is lit
 * as at the aircraft, and the light from the ground is one colour, with no
 * image of the ground rendered for it, which a WebGL 1 renderer can read back
 * only by waiting for the GPU. Call once the renderer has started.
 */
export function applySlowDeviceSkyDefaults(settings: SettingsRegistry): void {
  const reason = verySlowDeviceReason(settings.getDeviceContext());
  if (!reason) return;
  settings.setHostDefault("sky.surface.lighting", VIEWPOINT_SURFACE_LIGHTING_CHOICE.id,
    `a very slow device by ${reason}: imagery lit as at the aircraft, right below a low flight and a few dozen operations a pixel cheaper`);
  settings.setHostDefault("sky.groundLight.mode", "uniform",
    `a very slow device by ${reason}: the light from the ground as one colour, with no image of the ground rendered and read back`);
}

/**
 * Enables aerial perspective by default only on validated desktop WebGPU and
 * WebGL 2 tiers. Unvalidated tiers keep the tested Off fallback while retaining
 * terrestrial exposure metering. Call once the renderer has started.
 */
export function applyAerialPerspectiveDefaults(settings: SettingsRegistry): void {
  const context = settings.getDeviceContext();
  const fallback = aerialPerspectiveFallbackReason(context);
  settings.setHostDefault(
    "sky.atmosphere.aerialPerspective",
    fallback === null ? "on" : "off",
    fallback === null
      ? `validated desktop ${context.rendererMode} tier: finite-path aerial perspective meets accuracy and frame budgets`
      : `aerial perspective stays off by default (${fallback})`,
  );
}
