import type { JSBSimSdk } from "@felipegalind0/jsbsim";
import { slewGimbal } from "@0sfs/camera-gimbal";
import {
  DEFAULT_WAYPOINT_COST_WEIGHTS,
  WaypointGuidance,
  geodeticDeltaNed,
  type WaypointGuidanceOutput,
  type WaypointVehicleEnvelope,
} from "@0sfs/multirotor/waypointGuidance";
import { CONTROL } from "@0sfs/multirotor/layout";
import type { FlightCommand } from "@0sfs/multirotor/multirotor";
import { groundContactClearanceMeters } from "@0sfs/ground-contact/groundContactClearance";
import { rotorShaftPowerW, type DroneStickCommand, type DroneWaypointRequest } from "./droneGate";
import { createDroneFlightModel, type DroneFlightModel, type DroneFlightTelemetry } from "./droneFlightModel";
import { clamp, dead, PHYSICS_DT, wrap, type DroneProfile } from "./droneTypes";

export interface DroneHold {
  /** Horizontal coordinates stay null together until braking finishes. */
  lat: number | null;
  lon: number | null;
  alt: number | null;
}

export interface DroneCommandInput {
  profile: DroneProfile;
  command: DroneStickCommand;
  psi: number;
  latDeg: number;
  lonDeg: number;
  altM: number;
  vn: number;
  ve: number;
  vd: number;
  hold: DroneHold | null;
  aglM: number | null;
  touchdownAglM: number;
  onGround: boolean;
  armed: boolean;
  dt: number;
  gimbalDeg: number;
}

export interface DroneCommandPlan {
  flight: FlightCommand;
  hold: DroneHold | null;
  gimbalDeg: number;
}

const HOLD_SPEED_MPS = 0.1;

/** Sticks and independent hold anchors command velocity; the multirotor flies it. */
export function planDroneCommand(input: DroneCommandInput): DroneCommandPlan {
  const { profile, command, dt } = input;
  const pitch = dead(command.pitch, profile.deadzone);
  const roll = dead(command.roll, profile.deadzone);
  const vertical = dead(command.vertical, profile.deadzone);
  const yaw = dead(command.yaw, profile.deadzone);
  const mode = command.sport ? profile.modes.sport : profile.modes.normal;
  let hold = input.hold;
  const horizontalHeld = pitch === 0 && roll === 0;
  const verticalHeld = vertical === 0;
  if (horizontalHeld || verticalHeld) {
    // Release commands zero velocity first; position hold starts where braking ends.
    const horizontalStopped = Math.hypot(input.vn, input.ve) <= HOLD_SPEED_MPS;
    const verticalStopped = Math.abs(input.vd) <= HOLD_SPEED_MPS;
    const lat = horizontalHeld ? hold?.lat ?? (horizontalStopped ? input.latDeg : null) : null;
    const lon = horizontalHeld ? hold?.lon ?? (horizontalStopped ? input.lonDeg : null) : null;
    const alt = verticalHeld ? hold?.alt ?? (verticalStopped ? input.altM : null) : null;
    if (!hold || hold.lat !== lat || hold.lon !== lon || hold.alt !== alt) hold = { lat, lon, alt };
  } else hold = null;

  let vn = pitch * mode.speedMps * Math.cos(input.psi) - roll * mode.speedMps * Math.sin(input.psi);
  let ve = pitch * mode.speedMps * Math.sin(input.psi) + roll * mode.speedMps * Math.cos(input.psi);
  let vd = vertical >= 0 ? -vertical * mode.climbMps : -vertical * mode.descentMps;
  if (horizontalHeld && hold && hold.lat !== null && hold.lon !== null) {
    const northError = (input.latDeg - hold.lat) * 111320;
    const eastError = wrap((input.lonDeg - hold.lon) * Math.PI / 180) * 180 / Math.PI
      * Math.cos(hold.lat * Math.PI / 180) * 111320;
    vn = clamp(-profile.kPos * northError, -profile.positionHoldMps, profile.positionHoldMps);
    ve = clamp(-profile.kPos * eastError, -profile.positionHoldMps, profile.positionHoldMps);
  }
  if (verticalHeld && hold && hold.alt !== null) {
    vd = clamp(profile.kPos * (input.altM - hold.alt), -mode.climbMps, mode.descentMps);
  }
  if (vd > 0 && input.aglM !== null && Number.isFinite(input.aglM)) {
    vd = Math.min(vd, Math.max(0.1, (input.aglM - input.touchdownAglM) * 0.5));
  }
  const yawRateMaxRad = mode.yawRateDeg * Math.PI / 180;
  return {
    flight: {
      vn, ve, vd,
      yawMode: command.yawMode === "angle" ? CONTROL.YAW_HEADING : CONTROL.YAW_RATE,
      yaw: command.yawMode === "angle" ? (command.yawAngleDeg === null ? input.psi : command.yawAngleDeg * Math.PI / 180) : yaw * yawRateMaxRad,
      mode: !input.armed ? CONTROL.MODE_STOPPED : input.onGround && vertical <= 0 ? CONTROL.MODE_IDLE : CONTROL.MODE_FLYING,
      tanTiltMax: Math.tan(mode.tiltMaxDeg * Math.PI / 180),
      yawRateMaxRad,
    },
    hold,
    gimbalDeg: slewGimbal(input.gimbalDeg, command.gimbalPitchDeg, dt,
      profile.gimbalMinDeg, profile.gimbalMaxDeg, profile.gimbalSlewDeg),
  };
}

export interface DroneControllerStep extends DroneFlightTelemetry {
  psi: number;
  gimbalDeg: number;
  armed: boolean;
  waypointGuidance: WaypointGuidanceOutput | null;
  waypointLanded: boolean;
}

export interface DroneController {
  step(sdk: JSBSimSdk, command: DroneStickCommand, dt: number, terrainMeters: number | null,
    waypoint?: DroneWaypointRequest | null, motorsDisabled?: boolean): DroneControllerStep;
  gimbalDeg(): number;
  reset(): void;
  /**
   * A repeatable hover after a placement: the next accepted sample arms an
   * airborne aircraft and anchors its position and height there, even while
   * it still moves. The gimbal levels and the rotors restart at hover speed.
   */
  resetHover(): void;
  dispose(): void;
}

export function createDroneController(profile: DroneProfile): DroneController {
  const waypointGuidance = new WaypointGuidance();
  let waypointOutput: WaypointGuidanceOutput | null = null;
  let waypointTargetId: string | null = null;
  let takeoffAuthorizedTargetId: string | null = null;
  let landingWaypointId: string | null = null;
  let touchdownDwellSeconds = 0;
  let waypointLanded = false;
  let hold: DroneHold | null = null;
  let gimbal = 0;
  let psi = 0;
  let armed: boolean | null = null;
  let disarmSeconds = 0;
  let complained = false;
  let model: DroneFlightModel | null = null;
  let boundSdk: JSBSimSdk | null = null;
  let touchdownAglM = 0;
  let hoverPending = false;
  const stopped: DroneFlightTelemetry = {
    acoustic: { valid: false, armed: false, simTimeS: 0, airDensityKgM3: 0, airVelocityBodyMps: [0, 0, 0],
      rotors: profile.rotors.map(() => ({ rpm: 0, thrustN: 0, shaftTorqueNm: 0, inducedVelocityMps: 0, vrs: 0, valid: false })) },
    rpm: profile.rotors.map(() => 0), hoverRpm: 0, maxRpm: profile.propeller.maxRpm, onGround: false, aglM: null, simTimeS: 0,
  };
  function clear() {
    hold = null; gimbal = 0; psi = 0; armed = null; disarmSeconds = 0;
    waypointGuidance.reset(); waypointOutput = null;
    waypointTargetId = null; takeoffAuthorizedTargetId = null; landingWaypointId = null;
    touchdownDwellSeconds = 0; waypointLanded = false;
  }
  function result(): DroneControllerStep {
    return { ...(model?.telemetry() ?? stopped), psi, gimbalDeg: gimbal, armed: armed ?? false,
      waypointGuidance: waypointOutput, waypointLanded };
  }
  return {
    gimbalDeg: () => gimbal,
    reset() { clear(); complained = false; hoverPending = false; model?.reset(); },
    resetHover() { clear(); complained = false; hoverPending = true; model?.reset(); },
    step(sdk, command, dt, terrainMeters, waypoint = null, motorsDisabled = false) {
      if (!Number.isFinite(dt) || Math.abs(dt - PHYSICS_DT) > 1e-9) {
        if (!complained) {
          complained = true;
          throw new Error("The drone controller steps at 120 Hz.");
        }
        return result();
      }
      if (!model || boundSdk !== sdk) {
        model?.dispose();
        model = null;
        boundSdk = null;
        clear();
        touchdownAglM = groundContactClearanceMeters(sdk, 0, 0);
        model = createDroneFlightModel(sdk, profile);
        boundSdk = sdk;
      }
      const sample = model.read(terrainMeters);
      if (!sample) return result();
      if (sample.reset) clear();
      psi = sample.psi;
      if (!waypoint) {
        waypointTargetId = null;
        takeoffAuthorizedTargetId = null;
        landingWaypointId = null;
        touchdownDwellSeconds = 0;
        waypointLanded = false;
      } else if (waypoint.targetId !== waypointTargetId) {
        waypointTargetId = waypoint.targetId;
        takeoffAuthorizedTargetId = null;
        landingWaypointId = null;
        touchdownDwellSeconds = 0;
        waypointLanded = false;
      }
      if (hoverPending) {
        hoverPending = false;
        armed = !sample.onGround;
        hold = { lat: sample.latDeg, lon: sample.lonDeg, alt: sample.altM };
      }
      armed ??= !sample.onGround;
      if (waypoint?.takeoffRequested && sample.onGround && takeoffAuthorizedTargetId !== waypoint.targetId) {
        armed = true;
        takeoffAuthorizedTargetId = waypoint.targetId;
      }
      const vertical = dead(command.vertical, profile.deadzone);
      if (sample.onGround && vertical > 0.5) armed = true;
      if (sample.onGround && vertical < -0.5) {
        disarmSeconds += dt;
        if (disarmSeconds >= 1 - 1e-9) armed = false;
      } else disarmSeconds = 0;
      if (!waypoint) {
        waypointGuidance.reset();
        waypointOutput = null;
      }
      // Keep the rotor plant and airframe drag stepping after loss of power.
      if (motorsDisabled) {
        armed = false;
        waypoint = null;
      }
      const plan = planDroneCommand({
        profile, command, dt, psi, latDeg: sample.latDeg, lonDeg: sample.lonDeg, altM: sample.altM,
        vn: sample.vn, ve: sample.ve, vd: sample.vd,
        hold, aglM: model.telemetry().aglM, touchdownAglM, onGround: sample.onGround, armed, gimbalDeg: gimbal,
      });
      let flight = plan.flight;
      if (waypoint) {
        const mode = command.sport ? profile.modes.sport : profile.modes.normal;
        const priorAcoustic = model.telemetry().acoustic;
        // The quad plant has rotor shaft torque and RPM, but no battery/ESC
        // model. Supply shaft power as its measured physical proxy; real FC
        // adapters should pass electrical power from battery voltage/current.
        const costs = { ...DEFAULT_WAYPOINT_COST_WEIGHTS, ...waypoint.costs };
        const vehicle: WaypointVehicleEnvelope = {
          maxHorizontalSpeedMps: mode.speedMps,
          maxClimbSpeedMps: mode.climbMps,
          maxDescentSpeedMps: mode.descentMps,
          massKg: sample.massKg,
          powerW: rotorShaftPowerW(priorAcoustic),
        };
        waypointOutput = waypointGuidance.step({
          dtSeconds: dt,
          targetId: waypoint.targetId,
          targetDeltaNedM: geodeticDeltaNed(
            { latitudeDeg: sample.latDeg, longitudeDeg: sample.lonDeg, altitudeMslM: sample.altM },
            {
              latitudeDeg: waypoint.targetLatitudeDeg,
              longitudeDeg: waypoint.targetLongitudeDeg,
              altitudeMslM: waypoint.targetAltitudeMslM,
            },
          ),
          velocityNedMps: { north: sample.vn, east: sample.ve, down: sample.vd },
          arrivalSpeedMps: waypoint.arrivalSpeedMps,
          arrivalRadiusM: waypoint.arrivalRadiusM,
          landAtWaypoint: waypoint.landAtWaypoint,
          costs,
          vehicle,
        });
        if (waypointOutput.active) {
          const takeoffAuthorized = waypoint.takeoffRequested === true;
          const mayFly = armed && (!sample.onGround || takeoffAuthorized);
          flight = {
            ...plan.flight,
            vn: waypointOutput.velocityGoalNedMps.north,
            ve: waypointOutput.velocityGoalNedMps.east,
            vd: waypointOutput.velocityGoalNedMps.down,
            mode: mayFly ? CONTROL.MODE_FLYING : sample.onGround ? CONTROL.MODE_IDLE : CONTROL.MODE_STOPPED,
          };
          hold = null;
          if (waypointOutput.landRequest && waypoint.landAtWaypoint) landingWaypointId = waypoint.targetId;
        }
      }
      if (waypoint && landingWaypointId === waypoint.targetId) {
        if (sample.onGround) {
          const settled = Math.hypot(sample.vn, sample.ve) < 0.5 && Math.abs(sample.vd) < 0.5;
          touchdownDwellSeconds = settled ? touchdownDwellSeconds + dt : 0;
          waypointLanded = touchdownDwellSeconds >= 0.5;
          if (waypointLanded) armed = false;
          flight = {
            ...flight, vn: 0, ve: 0, vd: 0,
            mode: waypointLanded ? CONTROL.MODE_STOPPED : CONTROL.MODE_IDLE,
          };
        } else {
          touchdownDwellSeconds = 0;
          waypointLanded = false;
          const aglM = model.telemetry().aglM;
          // Do not descend on an unknown ground surface. Near touchdown the
          // rate falls with clearance, which is more portable than an
          // airframe-specific timed flare.
          const downMps = aglM === null ? 0 : clamp((aglM - touchdownAglM) * 0.5, 0.12, 0.5);
          flight = {
            ...flight, vn: 0, ve: 0, vd: downMps,
            mode: armed ? CONTROL.MODE_FLYING : CONTROL.MODE_STOPPED,
          };
          hold = null;
        }
      }
      if (Object.values(plan.flight).every(Number.isFinite)) {
        hold = waypointOutput?.active || (waypoint !== null && landingWaypointId === waypoint.targetId)
          ? null : plan.hold;
        if (Number.isFinite(plan.gimbalDeg)) gimbal = plan.gimbalDeg;
      }
      if (Object.values(flight).every(Number.isFinite)) model.step(flight, armed);
      else model.step(plan.flight, armed);
      return result();
    },
    dispose() { model?.dispose(); model = null; boundSdk = null; hoverPending = false; clear(); },
  };
}
