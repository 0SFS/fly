import { Matrix, Vector3, type TransformNode } from "@babylonjs/core";
import { getAircraftDefinition } from "@0sfs/aircraft/aircraftCatalog";
import { createRotatingProp } from "@0sfs/rotating-prop";
import type { DroneProfile } from "./droneTypes";
import { droneMotorPosition } from "./droneMotorTelemetry";

/** Bind the authored hubs by position, since mesh order and motor order differ.
 * Both a piloted aircraft and another aircraft in the scene use the same rig. */
export function createDroneRotorVisuals() {
  let pivots: TransformNode[] = [];
  let drives: { index: number; prop: ReturnType<typeof createRotatingProp> }[] = [];
  function dispose() {
    for (const drive of drives) drive.prop.dispose();
    drives = [];
    pivots = [];
  }
  function bind(root: TransformNode, profile: DroneProfile) {
    const { rotors = [] } = getAircraftDefinition(profile.id as Parameters<typeof getAircraftDefinition>[0]);
    const nodes = root.getChildTransformNodes?.() ?? [];
    const hubs = rotors.map(binding => nodes.find(node => node.name === binding.node))
      .filter((node): node is TransformNode => node !== undefined);
    if (hubs.length === pivots.length && hubs.every((node, index) => node === pivots[index])) return drives.length > 0;
    dispose();
    pivots = hubs;
    if (!hubs.length) return false;
    root.computeWorldMatrix(true);
    const inverse = Matrix.Invert(root.getWorldMatrix());
    for (const node of pivots) {
      node.computeWorldMatrix(true);
      const point = Vector3.TransformCoordinates(node.getAbsolutePosition(), inverse);
      const position = droneMotorPosition(point.x, point.z);
      const index = profile.rotors.findIndex(rotor => rotor.position === position);
      if (index < 0) continue;
      const binding = rotors.find(binding => binding.node === node.name)!;
      // Physics spin is about body +Z (down). The visual axes point up.
      const prop = createRotatingProp({ node, axis: Vector3.FromArray(binding.axis), radius: binding.radiusMeters,
        blades: binding.blades, direction: -profile.rotors[index]!.spin });
      drives.push({ index, prop });
    }
    return drives.length > 0;
  }
  return {
    bind, dispose,
    update(rpm: (index: number) => number, seconds: number, flatDiscs: boolean) {
      for (const { prop, index } of drives) prop.update(rpm(index) * Math.PI / 30, seconds, seconds === 0, flatDiscs);
    },
  };
}
