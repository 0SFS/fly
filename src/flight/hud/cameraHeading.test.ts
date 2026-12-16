import { describe, expect, it } from "vitest";
import { NullEngine, Scene, Quaternion, TransformNode } from "@babylonjs/core";
import { createCameraFollow } from "@0sfs/aircraft/cameraFollow";
import { createPlaceholderAircraft } from "@0sfs/aircraft/createPlaceholderAircraft";
import { cameraAttitudeView, createViewHeading } from "./cameraAttitudeView";
import type { AttitudeView } from "./attitudeIndicator";

const view = (h: number, pitch = 0): AttitudeView => {
  const s = Math.sin(h),
    c = Math.cos(h),
    x = Math.cos(pitch),
    z = Math.sin(pitch);
  return [x * c, -s, -z * c, x * s, c, -z * s, z, 0, x];
};
describe("camera compass", () => {
  it.each([0, 73, 180, -115, 179.999, -179.999])("projects displayed azimuth %d through a steep view", (deg) => {
    const sample = createViewHeading(),
      h = (deg * Math.PI) / 180;
    expect(sample(view(h, 1.5), 0.01)).toEqual({
      cameraHeadingRad: expect.closeTo(h, 8),
      cameraHeadingValid: true,
    });
    expect(sample(view(0, Math.PI / 2), 0.01).cameraHeadingRad).toBeCloseTo(h, 8);
  });
  it("retains manual compass turns at a pole and switches back to direct projection away from it", () => {
    const read = createViewHeading();
    read(view(0), 0.01);
    const vertical = view(0.1, Math.PI / 2);
    expect(read(vertical, 0.01, Math.PI * 1.25).cameraHeadingRad).toBeCloseTo(-0.75 * Math.PI);
    expect(read(view(-1.8), 0.01, 2).cameraHeadingRad).toBeCloseTo(-1.8);
  });
  it("uses the right vector on pole startup, then expires missing views", () => {
    const read = createViewHeading();
    expect(read(null, 0.01).cameraHeadingValid).toBe(false);
    expect(read(view(-1, Math.PI / 2), 0.01).cameraHeadingRad).toBeCloseTo(-1);
    expect(read(null, 0.2).cameraHeadingValid).toBe(true);
    expect(read(null, 0.01).cameraHeadingValid).toBe(false);
    expect(read(view(2), 0.01).cameraHeadingRad).toBeCloseTo(2);
  });
});

it.each([true, false])(
  "follows the live orbit with an independently rotating model (right-handed=%s)",
  (rightHanded) => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    scene.useRightHandedSystem = rightHanded;
    const aircraft = createPlaceholderAircraft(scene, new TransformNode("origin", scene));
    const follow = createCameraFollow(),
      heading = createViewHeading();
    let previous = 0;
    try {
      for (const degrees of [0, 73, 180, -115, 0]) {
        const azimuth = (degrees * Math.PI) / 180;
        aircraft.orbitChaseCamera(azimuth - previous, 0);
        previous = azimuth;
        for (const headingRad of [0, 1.25, -2, 3.14]) {
          aircraft.root.rotationQuaternion = Quaternion.RotationYawPitchRoll(headingRad, Math.PI / 2, 0.7);
          aircraft.root.computeWorldMatrix(true);
          aircraft.setChaseFrame(
            follow.update(
              "planet",
              {
                headingRad,
                northVelocityFps: 90,
                eastVelocityFps: 10,
                verticalSpeedFps: 7,
              },
              1 / 60,
            ),
          );
          const read = heading(cameraAttitudeView(scene.activeCamera), 1 / 120);
          expect(read.cameraHeadingValid).toBe(true);
          const error = read.cameraHeadingRad - azimuth;
          expect(Math.abs(Math.atan2(Math.sin(error), Math.cos(error)))).toBeLessThan(1e-5);
        }
      }
    } finally {
      aircraft.dispose();
      scene.dispose();
      engine.dispose();
    }
  },
);
