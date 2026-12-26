import { NullEngine, Quaternion, Scene, TransformNode, UniversalCamera, Vector3 } from "@babylonjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARRIVAL_RESUME_IDLE_MS, ARRIVAL_RESUME_SECONDS, createArrivalProgress, createLoadingCamera } from "./loadingCamera";

const disposals: Array<() => void> = [];
afterEach(() => { for (const dispose of disposals.splice(0).reverse()) dispose(); vi.restoreAllMocks(); });

describe("arrival timeline", () => {
  it("finishes in three seconds without an ETA instead of approaching forever", () => {
    const progress = createArrivalProgress();
    let value = 0;
    for (let frame = 0; frame < 180; frame++) value = progress.step(1 / 60, null, false);
    expect(value).toBe(1);
  });
  it("stays continuous and monotonic when estimates lengthen or shorten", () => {
    const progress = createArrivalProgress();
    let previous = 0;
    for (let frame = 0; frame < 480; frame++) {
      const eta = frame < 60 ? 4000 : frame < 120 ? 9000 : 2000;
      const value = progress.step(1 / 60, eta, false);
      expect(value).toBeGreaterThanOrEqual(previous);
      expect(value - previous).toBeLessThan(0.04);
      previous = value;
    }
    expect(previous).toBe(1);
  });
  it("finishes smoothly after early final readiness and ignores invalid elapsed time", () => {
    const progress = createArrivalProgress();
    const first = progress.step(0.1, 8000, false);
    for (const dt of [0, -1, NaN, Infinity]) expect(progress.step(dt, 1000, true)).toBe(first);
    let previous = first;
    for (let frame = 0; frame < 40; frame++) {
      const next = progress.step(1 / 60, 8000, true);
      expect(next - previous).toBeLessThan(0.03);
      previous = next;
    }
    expect(previous).toBe(1);
  });
});

function cameraFixture(reducedMotion = false, anchor = Vector3.Zero(), rightHanded = false) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  scene.useRightHandedSystem = rightHanded;
  const parent = new TransformNode("camera-parent", scene);
  parent.position.set(40, 30, 20);
  parent.rotationQuaternion = Quaternion.RotationYawPitchRoll(0.5, 0.2, 0.1);
  const target = new UniversalCamera("flight-camera", new Vector3(2, 5, -10), scene);
  target.parent = parent;
  target.rotationQuaternion = Quaternion.RotationYawPitchRoll(0.2, -0.15, 0.05);
  scene.activeCamera = target;
  scene.activeCameras = [target];
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const render = vi.fn(), beginContinuous = vi.fn(), endContinuous = vi.fn();
  const gesture = { active: false };
  const arrival = createLoadingCamera({ scene, target, anchor, up: Vector3.Up(), requestRender: render, reducedMotion,
    beginContinuous, endContinuous, isGestureActive: () => gesture.active });
  disposals.push(() => { arrival.dispose(); scene.dispose(); engine.dispose(); });
  return {
    scene, target, parent, arrival, render, beginContinuous, endContinuous, gesture,
    frame(dt = 1 / 60) { now += dt * 1000; arrival.step(); },
    /** Frames for this long, in seconds. */
    frames(seconds: number) { for (let frame = 0; frame < Math.round(seconds * 60); frame++) this.frame(); },
  };
}

describe("loading camera", () => {
  it("updates the primary camera before pose capture and leaves the rendered pose alone", () => {
    const t = cameraFixture();
    const presentation = t.scene.activeCamera!;
    expect(t.scene.activeCameras?.[0] === presentation).toBe(true);
    const start = presentation.position.clone();
    t.arrival.update({ minimumReady: true, finalReady: true, groundReady: false, estimatedRemainingMs: 0 });
    t.frames(1);
    expect(presentation.position.equals(start)).toBe(true);
    t.arrival.update({ minimumReady: true, finalReady: true, groundReady: true, estimatedRemainingMs: 0 });
    t.frame();
    const sampled = presentation.position.clone();
    expect(sampled.equals(start)).toBe(false);
    t.scene.onBeforeRenderObservable.notifyObservers(t.scene);
    expect(presentation.position.equals(sampled)).toBe(true);
    t.frames(1);
    expect(t.scene.activeCameras?.[0] === t.target).toBe(true);
  });

  it("still returns from a drag after Spawn now even when terrain keeps reporting missing detail", () => {
    const t = cameraFixture();
    t.arrival.takeover();
    t.arrival.spawnNow();
    t.arrival.orbit(0.1, -0.2);
    t.arrival.update({ minimumReady: false, finalReady: false, estimatedRemainingMs: null });
    t.frames(ARRIVAL_RESUME_IDLE_MS / 1000 + ARRIVAL_RESUME_SECONDS + 0.2);
    expect(t.arrival.isFinished()).toBe(true);
    expect(t.scene.activeCamera).toBe(t.target);
  });

  it.each([true, false])("keeps the destination on the camera axis during arrival, drag and zoom (right handed %s)", rightHanded => {
    const anchor = new Vector3(40, 30, 20);
    const t = cameraFixture(false, anchor, rightHanded);
    t.parent.rotationQuaternion = Quaternion.RotationYawPitchRoll(Math.PI - 222 * Math.PI / 180, -0.035, 0);
    t.target.rotationQuaternion = null;
    t.target.position.set(0, 2.2, -14);
    t.target.setTarget(Vector3.Zero());
    const expectCentered = () => {
      const view = t.scene.activeCamera!.getViewMatrix(true);
      const local = Vector3.TransformCoordinates(anchor, view);
      expect(rightHanded ? -local.z : local.z).toBeGreaterThan(0);
      expect(Math.hypot(local.x, local.y) / Math.abs(local.z)).toBeLessThan(0.00001);
    };
    expectCentered();
    t.arrival.update({ minimumReady: true, finalReady: false, estimatedRemainingMs: null });
    t.frames(1.5);
    expectCentered();
    const eye = t.scene.activeCamera!.position;
    const before = eye.clone();
    t.arrival.orbit(0.25, -0.43);
    expectCentered();
    expect(Vector3.Distance(eye, before)).toBeGreaterThan(100);
    expect(Vector3.Distance(eye, anchor)).toBeCloseTo(Vector3.Distance(before, anchor), 3);
    t.arrival.zoom(0.74);
    expectCentered();
    expect(Vector3.Distance(eye, anchor)).toBeCloseTo(Vector3.Distance(before, anchor) * 0.74, 3);
    t.arrival.update({ minimumReady: true, finalReady: true, estimatedRemainingMs: 0 });
    for (let i = 0; i < 140; i++) {
      t.frame();
      expectCentered();
    }
    expect(t.scene.activeCamera).toBe(t.target);
  });

  it("waits for minimum detail then reaches the parented destination and releases ownership", () => {
    const t = cameraFixture();
    const presentation = t.scene.activeCamera!;
    const start = presentation.position.clone();
    for (let frame = 0; frame < 60; frame++) t.frame();
    expect(presentation.position.equals(start)).toBe(true);
    t.arrival.update({ minimumReady: true, finalReady: false, estimatedRemainingMs: null });
    for (let frame = 0; frame < 90; frame++) t.frame();
    const expected = t.target.globalPosition;
    expect(Vector3.Distance(presentation.position, expected)).toBeGreaterThan(1);
    expect(Vector3.Distance(presentation.position, start)).toBeGreaterThan(100);
    for (let frame = 0; frame < 90; frame++) t.frame();
    expect(t.arrival.isFinished()).toBe(true);
    expect(t.scene.activeCamera).toBe(t.target);
    expect(Vector3.Distance(presentation.position, t.target.globalPosition)).toBeLessThan(0.001);
    const expectedRotation = new Quaternion();
    t.target.getWorldMatrix().decompose(undefined, expectedRotation);
    expect(Math.abs(Quaternion.Dot((presentation as UniversalCamera).rotationQuaternion!, expectedRotation))).toBeCloseTo(1, 5);
    expect(presentation.isDisposed()).toBe(true);
    expect(t.beginContinuous).toHaveBeenCalledOnce();
    expect(t.endContinuous).toHaveBeenCalledOnce();
  });
  it("keeps the pilot's pose while the map loads, then comes down from it once they let go", () => {
    const t = cameraFixture();
    const presentation = t.scene.activeCamera! as UniversalCamera;
    t.arrival.update({ minimumReady: true, finalReady: false, estimatedRemainingMs: 4000 });
    t.frames(0.5);
    expect(t.arrival.orbit(0.2, -0.1)).toBe(true);
    expect(t.arrival.zoom(0.8)).toBe(true);
    const manualPose = presentation.position.clone();
    for (let frame = 0; frame < 120; frame++) {
      t.scene.activeCamera = t.target;
      t.frame();
    }
    expect(t.scene.activeCamera).toBe(presentation);
    expect(presentation.position.equals(manualPose)).toBe(true);
    expect(t.arrival.isManual()).toBe(true);
    expect(t.arrival.isFinished()).toBe(false);
    // Ready while the pilot still holds the camera: it stays.
    t.gesture.active = true;
    t.arrival.update({ minimumReady: true, finalReady: true, estimatedRemainingMs: 0 });
    t.frames(3);
    expect(presentation.position.equals(manualPose)).toBe(true);
    // Let go: it waits a moment, then comes down smoothly from there.
    t.gesture.active = false;
    t.frames(ARRIVAL_RESUME_IDLE_MS / 1000 - 0.1);
    expect(presentation.position.equals(manualPose)).toBe(true);
    expect(t.arrival.isManual()).toBe(true);
    const distance = Vector3.Distance(manualPose, t.target.globalPosition);
    let previous = presentation.position.clone(), largestStep = 0;
    for (let frame = 0; frame < (ARRIVAL_RESUME_SECONDS + 0.5) * 60 && !t.arrival.isFinished(); frame++) {
      t.frame();
      largestStep = Math.max(largestStep, Vector3.Distance(previous, presentation.position));
      previous = presentation.position.clone();
    }
    expect(largestStep).toBeLessThan(distance * 0.03);
    expect(t.arrival.isFinished()).toBe(true);
    expect(t.arrival.isManual()).toBe(false);
    expect(t.scene.activeCamera).toBe(t.target);
    expect(Vector3.Distance(presentation.position, t.target.globalPosition)).toBeLessThan(0.001);
  });
  it("stops coming down when the pilot takes the camera again, and comes down once they let go", () => {
    const t = cameraFixture();
    const presentation = t.scene.activeCamera!;
    t.arrival.takeover();
    t.arrival.update({ minimumReady: true, finalReady: true, estimatedRemainingMs: 0 });
    t.frames(ARRIVAL_RESUME_IDLE_MS / 1000 + 0.5);
    expect(t.arrival.isManual()).toBe(false);
    expect(t.arrival.isFinished()).toBe(false);
    expect(t.arrival.zoom(0.9)).toBe(true);
    const held = presentation.position.clone();
    t.frames(0.3);
    expect(presentation.position.equals(held)).toBe(true);
    t.frames(ARRIVAL_RESUME_IDLE_MS / 1000 + ARRIVAL_RESUME_SECONDS + 0.2);
    expect(t.arrival.isFinished()).toBe(true);
    expect(t.scene.activeCamera).toBe(t.target);
  });
  it("returns a manual view when minimum coverage is ready and finer detail is unavailable", () => {
    const t = cameraFixture();
    t.arrival.orbit(0.3, -0.25);
    t.arrival.update({ state: "unavailable", minimumReady: false, finalReady: false, estimatedRemainingMs: null });
    t.frames(3);
    expect(t.arrival.isManual()).toBe(true);
    t.arrival.update({ state: "unavailable", minimumReady: true, finalReady: false, estimatedRemainingMs: null });
    t.frames(ARRIVAL_RESUME_SECONDS + 0.2);
    expect(t.arrival.isFinished()).toBe(true);
    expect(t.scene.activeCamera).toBe(t.target);
  });

  it("holds continuous frames only while the camera travels, never while the pilot has it", () => {
    const t = cameraFixture();
    expect(t.beginContinuous).not.toHaveBeenCalled();
    t.arrival.update({ minimumReady: false, finalReady: false, estimatedRemainingMs: null });
    expect(t.beginContinuous).not.toHaveBeenCalled();
    t.arrival.update({ minimumReady: true, finalReady: false, estimatedRemainingMs: null });
    t.arrival.update({ minimumReady: true, finalReady: false, estimatedRemainingMs: null });
    expect(t.beginContinuous).toHaveBeenCalledOnce();
    t.arrival.takeover();
    expect(t.endContinuous).toHaveBeenCalledOnce();
    t.arrival.update({ minimumReady: true, finalReady: true, estimatedRemainingMs: 0 });
    expect(t.beginContinuous).toHaveBeenCalledOnce();
    // Coming down from where the pilot left it.
    t.frames(ARRIVAL_RESUME_IDLE_MS / 1000 + 0.1);
    expect(t.beginContinuous).toHaveBeenCalledTimes(2);
    expect(t.endContinuous).toHaveBeenCalledOnce();
    t.frames(ARRIVAL_RESUME_SECONDS + 0.2);
    expect(t.arrival.isFinished()).toBe(true);
    expect(t.endContinuous).toHaveBeenCalledTimes(2);
    t.arrival.dispose();
    expect(t.beginContinuous).toHaveBeenCalledTimes(2);
    expect(t.endContinuous).toHaveBeenCalledTimes(2);
  });
  it("uses the regular camera immediately with reduced motion and does not keep an observer", () => {
    const t = cameraFixture(true);
    expect(t.scene.activeCamera).toBe(t.target);
    t.arrival.update({ minimumReady: true, finalReady: true, estimatedRemainingMs: 0 });
    expect(t.arrival.isFinished()).toBe(true);
    expect(t.arrival.orbit(0.1, 0.1)).toBe(false);
    expect(t.scene.cameras).toEqual([t.target]);
  });
  it("releases callbacks and leaves a newly selected camera alone during cleanup", () => {
    const t = cameraFixture();
    const other = new UniversalCamera("explicit-view", Vector3.Zero(), t.scene);
    t.scene.activeCamera = other;
    t.arrival.dispose();
    expect(t.scene.activeCamera).toBe(other);
    const count = t.render.mock.calls.length;
    t.frame();
    t.arrival.update({ minimumReady: true, finalReady: true, estimatedRemainingMs: 0 });
    expect(t.render).toHaveBeenCalledTimes(count);
    expect(t.arrival.zoom(0.8)).toBe(false);
  });

  it("removes the temporary camera from the active multi-camera list before disposing its render passes", () => {
    const t = cameraFixture();
    const presentation = t.scene.activeCamera as UniversalCamera;
    const overlay = new UniversalCamera("overlay-camera", Vector3.Zero(), t.scene);
    t.scene.activeCameras = [presentation, overlay];
    const disposeCamera = presentation.dispose.bind(presentation);
    const disposeSpy = vi.spyOn(presentation, "dispose").mockImplementation(() => {
      expect(t.scene.activeCameras?.map(camera => camera.name)).toEqual([t.target.name, overlay.name]);
      disposeCamera();
    });

    t.arrival.dispose();

    expect(t.scene.activeCamera).toBe(t.target);
    expect(t.scene.activeCameras?.map(camera => camera.name)).toEqual([t.target.name, overlay.name]);
    expect(disposeSpy).toHaveBeenCalledOnce();
    expect(presentation.isDisposed()).toBe(true);
  });

  it("repairs the primary multi-camera entry before camera-change observers run", () => {
    const t = cameraFixture();
    const presentation = t.scene.activeCamera!;
    const overlay = new UniversalCamera("overlay-camera", Vector3.Zero(), t.scene);
    t.scene.activeCameras = [presentation, overlay];
    let activeListAtChange: string[] | undefined;
    const observer = t.scene.onActiveCameraChanged.add(() => {
      activeListAtChange = t.scene.activeCameras?.map(camera => camera.name);
    });

    t.arrival.dispose();

    t.scene.onActiveCameraChanged.remove(observer);
    expect(activeListAtChange).toEqual([t.target.name, overlay.name]);
    expect(presentation.isDisposed()).toBe(true);
  });

  it("replaces stale arrival entries with a camera the pilot selected during cleanup", () => {
    const t = cameraFixture();
    const presentation = t.scene.activeCamera!;
    const other = new UniversalCamera("explicit-view", Vector3.Zero(), t.scene);
    const overlay = new UniversalCamera("overlay-camera", Vector3.Zero(), t.scene);
    t.scene.activeCamera = other;
    t.scene.activeCameras = [presentation, overlay];

    t.arrival.dispose();

    expect(t.scene.activeCamera).toBe(other);
    expect(t.scene.activeCameras?.map(camera => camera.name)).toEqual([other.name, overlay.name]);
  });
});
