import { Quaternion, UniversalCamera, Vector3, type Camera, type Scene } from "@babylonjs/core";
import type { TerrainRegionProgress } from "foss-earth/runtime";

type ArrivalProgress = Pick<TerrainRegionProgress, "minimumReady" | "finalReady" | "estimatedRemainingMs">
  & { state?: TerrainRegionProgress["state"]; groundReady?: boolean };

/** How long after the pilot last moved the camera a ready arrival comes down. */
export const ARRIVAL_RESUME_IDLE_MS = 600;
/** How long the camera takes to come down from where the pilot left it. */
export const ARRIVAL_RESUME_SECONDS = 1.5;

/** Estimates change the remaining duration, never rewind progress or move it instantly. */
export function createArrivalProgress() {
  let value = 0, elapsed = 0;
  let deadline: number | null = null;
  let previousEstimate: number | null = null;
  let finalSeen = false;
  return {
    step(dt: number, remainingMs: number | null, ready: boolean): number {
      if (!Number.isFinite(dt) || dt <= 0 || value === 1) return value;
      dt = Math.min(0.1, dt);
      const estimate = remainingMs !== null && Number.isFinite(remainingMs) && remainingMs >= 0 ? remainingMs : null;
      if (deadline === null) deadline = elapsed + (estimate === null ? 3 : Math.max(0.5, Math.min(12, estimate / 1000 - 0.5)));
      else if (!finalSeen && estimate !== null && estimate !== previousEstimate) {
        deadline = elapsed + Math.max(0.5, Math.min(12, estimate / 1000 - 0.5));
      }
      previousEstimate = estimate;
      if (ready && !finalSeen) {
        finalSeen = true;
        deadline = Math.min(deadline, elapsed + 0.65);
      }
      // Interpolate from the current value over the remaining interval. A new
      // estimate changes speed, while the rendered position remains continuous.
      value += (1 - value) * Math.min(1, dt / Math.max(dt, deadline - elapsed));
      elapsed += dt;
      if (elapsed >= deadline - 1e-9) value = 1;
      return value;
    },
  };
}

/**
 * A presentation camera only. Region preparation never owns the render camera.
 * It comes down to the aircraft's camera as the map around it loads. A camera
 * gesture holds it where the pilot puts it; once the map is ready and the
 * pilot has let go, it comes down from there.
 */
export function createLoadingCamera(options: {
  scene: Scene; target: Camera; anchor: Vector3; up: Vector3; requestRender(): void; reducedMotion: boolean;
  beginContinuous?(): void; endContinuous?(): void;
  /** Whether a camera gesture is under way, such as a held drag or a pushed stick. */
  isGestureActive?(): boolean;
}) {
  const { scene, target, anchor, requestRender } = options;
  const selectCamera = (camera: Camera) => {
    // The renderer samples the first camera in the HUD's multi-camera list.
    if (scene.activeCameras?.length) scene.activeCameras[0] = camera;
    if (scene.activeCamera !== camera) scene.activeCamera = camera;
  };
  // Reduced motion uses the regular, interactive camera immediately. It must
  // never leave a stationary presentation camera covering the flight camera.
  if (options.reducedMotion) {
    selectCamera(target);
    return {
      update() {}, step() {}, spawnNow() {}, orbit: () => false, zoom: () => false, takeover() {},
      isFinished: () => true, isManual: () => false, dispose() {},
    };
  }
  const presentation = new UniversalCamera("flight-arrival-camera", anchor.add(options.up.normalizeToNew().scale(3000)), scene);
  presentation.inputs.clear();
  presentation.minZ = target.minZ;
  presentation.maxZ = target.maxZ;
  presentation.fov = target.fov;
  presentation.fovMode = target.fovMode;
  presentation.upVector.copyFrom(Vector3.Forward());
  presentation.setTarget(anchor);
  const initialRotation = presentation.rotationQuaternion?.clone() ?? Quaternion.FromEulerVector(presentation.rotation);
  presentation.rotationQuaternion = initialRotation.clone();
  presentation.updateUpVectorFromRotation = true;
  // Keep the eye's offset from the aircraft in camera coordinates. Turning
  // the view must turn that offset too, even several kilometres overhead.
  const inverse = new Quaternion();
  const localOffset = (eye: Vector3, orientation: Quaternion, result: Vector3) =>
    eye.subtractToRef(anchor, result).applyRotationQuaternionInPlace(inverse.copyFrom(orientation).conjugateInPlace());
  const startOffset = localOffset(presentation.position, initialRotation, new Vector3());
  const offset = new Vector3();
  const placeEye = (local: Vector3) => {
    presentation.position.copyFrom(local).applyRotationQuaternionInPlace(presentation.rotationQuaternion!).addInPlace(anchor);
  };
  let minimum = false, ready = false, manual = false, disposed = false, overridden = false;
  let held = false;
  const beginHold = () => { if (!held) { held = true; options.beginContinuous?.(); } };
  const releaseHold = () => { if (held) { held = false; options.endContinuous?.(); } };
  // When the pilot last had the camera, and its way down from where they left it.
  let lastGestureAt = -Infinity;
  let descent: { offset: Vector3; rotation: Quaternion; elapsed: number } | null = null;
  let remainingMs: number | null = null;
  let last = performance.now();
  const timeline = createArrivalProgress();
  const destination = new Vector3(), scale = new Vector3(), rotation = new Quaternion();
  const readTarget = () => {
    // The destination camera can be parented to the aircraft, cockpit or a
    // world-follow pivot. Force its view before reading its world transform.
    target.getViewMatrix(true);
    target.getWorldMatrix().decompose(scale, rotation, destination);
  };
  selectCamera(presentation);
  const takeover = () => {
    manual = true;
    descent = null;
    lastGestureAt = performance.now();
    releaseHold();
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    releaseHold();
    const replacement = scene.activeCamera === presentation ? target : scene.activeCamera ?? target;
    // FOSS Earth renders the main scene and HUD through activeCameras. The
    // renderer's camera-change listeners use its first entry synchronously.
    // Repair that primary entry before changing activeCamera so they never
    // migrate their post-processes to the temporary camera being disposed.
    const activeCameras = scene.activeCameras;
    if (activeCameras) {
      for (let index = 0; index < activeCameras.length; index++) {
        if (activeCameras[index] === presentation) activeCameras[index] = replacement;
      }
    }
    if (scene.activeCamera === presentation) selectCamera(target);
    presentation.dispose();
  };
  // Interpolate in the rotating view so a centered aircraft stays centered.
  // The destination can also have its own framing, such as a cockpit view.
  const travel = (fromOffset: Vector3, orientation: Quaternion, t: number) => {
    const eased = t * t * (3 - 2 * t);
    localOffset(destination, rotation, offset);
    Vector3.LerpToRef(fromOffset, offset, eased, offset);
    Quaternion.SlerpToRef(orientation, rotation, eased, presentation.rotationQuaternion!);
    placeEye(offset);
    if (t === 1) dispose();
    else requestRender();
  };
  // Step in the flight tick, before the renderer samples the camera for
  // frame generation, safe-area framing and the HUD.
  const step = () => {
    if (disposed) return;
    const now = performance.now();
    const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
    last = now;
    // Asset completion and the aircraft's normal camera update may select its
    // flight camera. This camera stays until it arrives, or until the pilot
    // explicitly selects another view or starts another placement.
    selectCamera(presentation);
    if (manual) {
      // The pilot's camera until the map is ready and they have let it go.
      if (!ready) return;
      if (options.isGestureActive?.()) lastGestureAt = now;
      if (now - lastGestureAt < ARRIVAL_RESUME_IDLE_MS) { requestRender(); return; }
      manual = false;
      descent = { offset: localOffset(presentation.position, presentation.rotationQuaternion!, new Vector3()),
        rotation: presentation.rotationQuaternion!.clone(), elapsed: 0 };
      beginHold();
    }
    if (descent) {
      readTarget();
      descent.elapsed += dt;
      travel(descent.offset, descent.rotation, Math.min(1, descent.elapsed / ARRIVAL_RESUME_SECONDS));
    } else if (minimum) {
      readTarget();
      travel(startOffset, initialRotation, timeline.step(dt, remainingMs, ready));
    }
  };
  const update = (progress: ArrivalProgress) => {
    if (disposed || overridden) return;
    // The surrounding region can finish before the ground under the aircraft.
    const unavailable = progress.state === "unavailable";
    if (progress.groundReady === false && !unavailable) return;
    minimum ||= progress.minimumReady;
    ready = progress.finalReady || (progress.minimumReady && unavailable);
    remainingMs = progress.estimatedRemainingMs;
    if (minimum && !manual) beginHold();
    if (minimum) requestRender();
  };
  requestRender();
  return {
    step, update,
    spawnNow() {
      // The lease keeps reporting progress after the pilot bypasses the wait.
      update({ minimumReady: true, finalReady: true, estimatedRemainingMs: 0 });
      overridden = true;
    },
    orbit(yaw: number, pitch: number): boolean {
      if (disposed || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return false;
      takeover();
      localOffset(presentation.position, presentation.rotationQuaternion!, offset);
      presentation.rotationQuaternion!.multiplyInPlace(Quaternion.RotationYawPitchRoll(yaw, pitch, 0)).normalize();
      placeEye(offset);
      requestRender();
      return true;
    },
    zoom(factor: number): boolean {
      if (disposed || !Number.isFinite(factor) || factor <= 0) return false;
      takeover();
      presentation.position.subtractInPlace(anchor).scaleInPlace(factor).addInPlace(anchor);
      requestRender();
      return true;
    },
    takeover() { if (!disposed) takeover(); },
    /** Whether the camera has reached the aircraft's, or was put away. */
    isFinished: () => disposed,
    /** Whether the pilot has the camera: it waits for them to let go. */
    isManual: () => manual && !disposed,
    dispose,
  };
}
