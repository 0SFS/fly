import {
  CONTROLLER_CONTRACT_VERSION,
  createStepToken,
  type ControllerCandidateResult,
  type ControllerPreStepSample,
  type PhysicsStepToken,
  type SignalPortDescriptor,
} from "./stepContract";

/**
 * Shared v1 C172P wing-level controller port specification for H1 / L1 / L3.
 *
 * Sign conventions match JSBSim FRD / validated C172P linkage:
 * - `pilot.roll`: normalized [-1, 1], positive right
 * - `attitude.bankRad`: radians, positive right wing down
 * - `body.rollRateRadS`: rad/s, positive right wing down
 * - `actuator.aileron`: normalized [-1, 1], positive right (rolls right on C172P)
 */
export const C172_WING_LEVEL_PROFILE_ID = "c172p-wing-level-v1" as const;

export const C172_WING_LEVEL_CAPABILITIES = [
  "c172p.roll-attitude",
  "c172p.body-roll-rate",
  "c172p.aileron-actuator",
] as const;

export const C172_WING_LEVEL_INPUT_PORTS: readonly SignalPortDescriptor[] = [
  {
    id: "pilot.roll",
    unit: "norm",
    frame: "pilot-input",
    sign: "positive-right",
    required: true,
    range: [-1, 1],
  },
  {
    id: "attitude.bankRad",
    unit: "rad",
    frame: "earth-ned",
    sign: "positive-right",
    required: true,
  },
  {
    id: "body.rollRateRadS",
    unit: "rad/s",
    frame: "body-frd",
    sign: "positive-right",
    required: true,
  },
] as const;

export const C172_WING_LEVEL_OUTPUT_PORTS: readonly SignalPortDescriptor[] = [
  {
    id: "actuator.aileron",
    unit: "norm",
    frame: "aircraft-actuator",
    sign: "positive-right",
    required: true,
    range: [-1, 1],
  },
] as const;

export interface WingLevelControllerState {
  readonly bankIntegralRadSec: number;
  readonly previousBankRad: number;
}

export const C172_WING_LEVEL_INITIAL_STATE: Readonly<WingLevelControllerState> = {
  bankIntegralRadSec: 0,
  previousBankRad: 0,
};

const FIXTURE_DT_60_HZ = 1 / 60;
const FIXTURE_PRE_STEP_TOKEN: PhysicsStepToken = createStepToken(1, 0, FIXTURE_DT_60_HZ);
const FIXTURE_ACCEPTED_POST_STEP_TOKEN: PhysicsStepToken = createStepToken(1, 1, FIXTURE_DT_60_HZ);
const FIXTURE_STALE_TOKEN: PhysicsStepToken = createStepToken(0, 0, FIXTURE_DT_60_HZ);

/**
 * Versioned v1 controller sample + candidate result fixture for L1 and L3.
 *
 * Represents a right-bank displacement (+0.25 rad ≈ +14.3°) with centered pilot
 * input (0) and near-zero roll rate (+0.02 rad/s) at 60 Hz. The wing-level
 * candidate requests left aileron (-0.258 norm) without mutating initial state.
 */
export const CONTROLLER_STEP_FIXTURE_V1: {
  readonly version: typeof CONTROLLER_CONTRACT_VERSION;
  readonly profileId: typeof C172_WING_LEVEL_PROFILE_ID;
  readonly physicsHz: 60;
  readonly inputPorts: readonly SignalPortDescriptor[];
  readonly outputPorts: readonly SignalPortDescriptor[];
  readonly initialState: Readonly<WingLevelControllerState>;
  readonly preStepSample: ControllerPreStepSample;
  readonly candidateResult: ControllerCandidateResult<WingLevelControllerState>;
  readonly acceptedPostStepToken: PhysicsStepToken;
  readonly staleGenerationCandidate: ControllerCandidateResult<WingLevelControllerState>;
} = {
  version: CONTROLLER_CONTRACT_VERSION,
  profileId: C172_WING_LEVEL_PROFILE_ID,
  physicsHz: 60,
  inputPorts: C172_WING_LEVEL_INPUT_PORTS,
  outputPorts: C172_WING_LEVEL_OUTPUT_PORTS,
  initialState: C172_WING_LEVEL_INITIAL_STATE,
  preStepSample: {
    version: CONTROLLER_CONTRACT_VERSION,
    aircraftId: "cessna-172",
    profileId: C172_WING_LEVEL_PROFILE_ID,
    capabilities: C172_WING_LEVEL_CAPABILITIES,
    token: FIXTURE_PRE_STEP_TOKEN,
    generation: FIXTURE_PRE_STEP_TOKEN.generation,
    step: FIXTURE_PRE_STEP_TOKEN.step,
    simTimeSec: FIXTURE_PRE_STEP_TOKEN.simTimeSec,
    dtSec: FIXTURE_PRE_STEP_TOKEN.dtSec,
    signals: {
      "pilot.roll": { value: 0, unit: "norm", frame: "pilot-input", sign: "positive-right" },
      "attitude.bankRad": { value: 0.25, unit: "rad", frame: "earth-ned", sign: "positive-right" },
      "body.rollRateRadS": { value: 0.02, unit: "rad/s", frame: "body-frd", sign: "positive-right" },
    },
  },
  candidateResult: {
    version: CONTROLLER_CONTRACT_VERSION,
    outputMode: "actuator-request",
    targetProfileId: C172_WING_LEVEL_PROFILE_ID,
    token: FIXTURE_PRE_STEP_TOKEN,
    generation: FIXTURE_PRE_STEP_TOKEN.generation,
    step: FIXTURE_PRE_STEP_TOKEN.step,
    simTimeSec: FIXTURE_PRE_STEP_TOKEN.simTimeSec,
    dtSec: FIXTURE_PRE_STEP_TOKEN.dtSec,
    outputs: {
      // Right bank (+0.25 rad) + slight right roll rate (+0.02 rad/s) with centered stick -> left aileron (< 0).
      "actuator.aileron": -0.258,
    },
    nextState: {
      bankIntegralRadSec: 0.25 * FIXTURE_DT_60_HZ,
      previousBankRad: 0.25,
    },
  },
  acceptedPostStepToken: FIXTURE_ACCEPTED_POST_STEP_TOKEN,
  staleGenerationCandidate: {
    version: CONTROLLER_CONTRACT_VERSION,
    outputMode: "actuator-request",
    targetProfileId: C172_WING_LEVEL_PROFILE_ID,
    token: FIXTURE_STALE_TOKEN,
    generation: FIXTURE_STALE_TOKEN.generation,
    step: FIXTURE_STALE_TOKEN.step,
    simTimeSec: FIXTURE_STALE_TOKEN.simTimeSec,
    dtSec: FIXTURE_STALE_TOKEN.dtSec,
    outputs: {
      "actuator.aileron": 0.5,
    },
    nextState: {
      bankIntegralRadSec: 99,
      previousBankRad: 0.25,
    },
  },
};

/**
 * Shared v1 SI NED/FRD truth payload fixture for A1 / A2 bridge and transport tests.
 * Matches the SITL JSON wire schema and initial LF-framed stationary truth.
 */
export interface SitlJsonTruthPayloadV1 {
  readonly timestamp: number;
  readonly imu: {
    readonly gyro: readonly [number, number, number];
    readonly accel_body: readonly [number, number, number];
  };
  readonly position: readonly [number, number, number];
  readonly velocity: readonly [number, number, number];
  readonly attitude: readonly [number, number, number];
  readonly airspeed: number;
}

export const SITL_TRUTH_FIXTURE_V1: {
  readonly version: 1;
  readonly profileId: "c172p-sitl-v1";
  readonly physicsHz: 120;
  readonly origin: {
    readonly latDeg: number;
    readonly lonDeg: number;
    readonly altMeters: number;
  };
  readonly stationaryInitialTruth: SitlJsonTruthPayloadV1;
  readonly stationaryWireFrame: string;
} = {
  version: 1,
  profileId: "c172p-sitl-v1",
  physicsHz: 120,
  origin: {
    latDeg: 34.0,
    lonDeg: -118.3,
    altMeters: 301.38,
  },
  stationaryInitialTruth: {
    timestamp: 0,
    imu: {
      gyro: [0, 0, 0],
      accel_body: [0, 0, -9.81],
    },
    position: [0, 0, 0],
    velocity: [0, 0, 0],
    attitude: [0, 0, 0],
    airspeed: 0,
  },
  stationaryWireFrame: "\n{\"timestamp\":0,\"imu\":{\"gyro\":[0,0,0],\"accel_body\":[0,0,-9.81]},\"position\":[0,0,0],\"velocity\":[0,0,0],\"attitude\":[0,0,0],\"airspeed\":0}\n",
};
