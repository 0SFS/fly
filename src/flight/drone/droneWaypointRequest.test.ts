import { describe, expect, it } from "vitest";
import {
  droneWaypointRequestFor,
  noteActiveAircraft,
  setDroneWaypointRequest,
} from "./droneGate";

describe("quad waypoint request boundary", () => {
  it("binds a NED request to one selected drone and clears it on aircraft change", () => {
    noteActiveAircraft("dji-air2s");
    setDroneWaypointRequest("dji-air2s", {
      targetId: "north-leg",
      targetLatitudeDeg: 44.976,
      targetLongitudeDeg: -93.235,
      targetAltitudeMslM: 265,
      arrivalSpeedMps: 0,
      arrivalRadiusM: 2,
      landAtWaypoint: false,
      takeoffRequested: true,
    });
    expect(droneWaypointRequestFor("dji-air2s")?.targetId).toBe("north-leg");
    expect(droneWaypointRequestFor("dji-mini2")).toBeNull();

    noteActiveAircraft("dji-mini2");
    expect(droneWaypointRequestFor("dji-air2s")).toBeNull();
  });

  it("refuses a request for an aircraft that is not selected", () => {
    noteActiveAircraft("dji-air2s");
    expect(() => setDroneWaypointRequest("dji-mini2", {
      targetId: "wrong-aircraft",
      targetLatitudeDeg: 44.976,
      targetLongitudeDeg: -93.235,
      targetAltitudeMslM: 265,
      arrivalSpeedMps: 0,
      arrivalRadiusM: 1,
      landAtWaypoint: false,
    })).toThrow("selected drone aircraft");
  });
});
