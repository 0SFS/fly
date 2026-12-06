import type { UniversalCamera } from "@babylonjs/core";
import type { CaptureOptions, CaptureRig } from "@0sfs/drone-camera/captureFrame";
import type { JpegShotMeta } from "@0sfs/drone-camera/jpegExif";
import type { CameraProfile } from "@0sfs/drone-camera/profile";
import type { DroneStill, DroneStillPose } from "./droneGate";

/** Lowercase hexadecimal SHA-256, from the platform's Web Crypto. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function wrap360(degrees: number): number {
  const wrapped = ((degrees % 360) + 360) % 360;
  return wrapped >= 360 - 1e-12 ? 0 : wrapped;
}

/** The pose a still's metadata records, in the units the simulator bridge reports. */
export function stillPose(meta: Omit<JpegShotMeta, "width" | "height" | "scale" | "focalPx">,
  position: { latDeg: number; lonDeg: number; altM: number; aglM: number | null }): DroneStillPose {
  return {
    headingDeg: wrap360(meta.yawDeg),
    pitchDeg: meta.pitchDeg,
    rollDeg: meta.rollDeg,
    gimbalPitchDeg: meta.gimbalPitchDeg,
    gimbalYawDeg: wrap360(meta.gimbalYawDeg ?? meta.yawDeg),
    gimbalRollDeg: meta.gimbalRollDeg ?? 0,
    ...position,
    timestampIso: meta.when.toISOString(),
  };
}

/**
 * The single-shot still both the desktop shutter and the simulator bridge use:
 * one offscreen capture, its digest, and the pose and simulation time it was taken at.
 */
export async function shootDroneStill(rig: CaptureRig, camera: UniversalCamera, profile: CameraProfile,
  meta: Omit<JpegShotMeta, "width" | "height" | "scale" | "focalPx">, pose: DroneStillPose, simTimeS: number,
  options: CaptureOptions = {}): Promise<DroneStill> {
  const shot = await rig.capture(camera, profile, meta, options);
  return { jpeg: shot.jpeg, width: shot.width, height: shot.height, scale: shot.scale, sha256: await sha256Hex(shot.jpeg), pose, simTimeS };
}
