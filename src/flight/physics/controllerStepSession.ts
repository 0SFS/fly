import {
  CONTROLLER_CONTRACT_VERSION,
  stepTokensEqual,
  validateControllerCandidate,
  type ControllerCandidateResult,
  type ControllerOutputMap,
  type ControllerOutputMode,
  type ControllerPreStepSample,
  type PhysicsStepResult,
  type SignalPortDescriptor,
} from "./stepContract";

export interface ControllerStepSessionOptions<TState> {
  readonly outputMode: ControllerOutputMode;
  readonly targetProfileId: string;
  readonly outputPorts: readonly SignalPortDescriptor[];
  /** Returns a fresh copy of the controller's declared initial state. */
  readonly initialState: () => TState;
  /**
   * Pure controller evaluator. Must return candidate outputs and `nextState`
   * without mutating `state`.
   */
  readonly evaluate: (
    sample: ControllerPreStepSample,
    state: Readonly<TState>,
  ) => ControllerCandidateResult<TState>;
  /** Initial generation matching the host's current token generation. Default: 1. */
  readonly initialGeneration?: number;
}

export type CandidateEvaluateOutcome<TState> =
  | { readonly ok: true; readonly candidate: ControllerCandidateResult<TState> }
  | { readonly ok: false; readonly reason: string };

export type CandidateCommitOutcome =
  | "committed"
  | "discarded"
  | "reset-discontinuity"
  | "rejected-stale";

export interface ControllerStepSession<TState> {
  getGeneration(): number;
  getCommittedState(): Readonly<TState>;
  getLastAppliedOutputs(): ControllerOutputMap | null;
  getPendingCandidate(): ControllerCandidateResult<TState> | null;
  getStats(): {
    readonly evaluations: number;
    readonly commits: number;
    readonly discards: number;
    readonly rejectedStale: number;
    readonly invalidCandidates: number;
    readonly resets: number;
  };
  /**
   * Evaluates the controller against a pre-step sample without mutating
   * committed state. Validates version, generation, token match, and finite
   * bounded outputs.
   */
  evaluateForStep(sample: ControllerPreStepSample): CandidateEvaluateOutcome<TState>;
  /**
   * Commits the pending candidate only if `stepResult` is `"advanced"` with a
   * matching `preStepToken` and generation. Discards on `"held"`, resets to
   * declared initial state on `"discontinuity"`, and rejects stale tokens.
   */
  commitIfAccepted(stepResult: PhysicsStepResult): CandidateCommitOutcome;
  /**
   * Explicitly attempts to commit a supplied candidate result (e.g., an
   * out-of-band or delayed reply) against a physics step result.
   */
  commitCandidate(
    candidate: ControllerCandidateResult<TState>,
    stepResult: PhysicsStepResult,
  ): CandidateCommitOutcome;
  /** Resets committed state to declared initial state for a new generation. */
  resetForGeneration(generation: number): void;
}

export function createControllerStepSession<TState>(
  options: ControllerStepSessionOptions<TState>,
): ControllerStepSession<TState> {
  let generation = options.initialGeneration ?? 1;
  let committedState: TState = options.initialState();
  let lastAppliedOutputs: ControllerOutputMap | null = null;
  let pendingCandidate: ControllerCandidateResult<TState> | null = null;

  let evaluations = 0;
  let commits = 0;
  let discards = 0;
  let rejectedStale = 0;
  let invalidCandidates = 0;
  let resets = 0;

  const resetToInitial = (nextGeneration: number): void => {
    generation = nextGeneration;
    committedState = options.initialState();
    pendingCandidate = null;
    resets += 1;
  };

  const commitCandidate = (
    candidate: ControllerCandidateResult<TState> | null,
    stepResult: PhysicsStepResult,
  ): CandidateCommitOutcome => {
    if (stepResult.kind === "discontinuity") {
      pendingCandidate = null;
      resetToInitial(stepResult.token.generation);
      return "reset-discontinuity";
    }
    if (stepResult.kind === "held") {
      if (pendingCandidate !== null) {
        pendingCandidate = null;
        discards += 1;
      }
      return "discarded";
    }
    if (!candidate) {
      rejectedStale += 1;
      return "rejected-stale";
    }
    if (
      stepResult.token.generation !== generation
      || !stepTokensEqual(candidate.token, stepResult.preStepToken)
    ) {
      pendingCandidate = null;
      rejectedStale += 1;
      return "rejected-stale";
    }
    const validation = validateControllerCandidate(candidate, stepResult.preStepToken, options.outputPorts);
    if (!validation.ok) {
      pendingCandidate = null;
      invalidCandidates += 1;
      return "rejected-stale";
    }
    committedState = candidate.nextState;
    lastAppliedOutputs = { ...candidate.outputs };
    pendingCandidate = null;
    commits += 1;
    return "committed";
  };

  return {
    getGeneration: () => generation,
    getCommittedState: () => committedState,
    getLastAppliedOutputs: () => lastAppliedOutputs,
    getPendingCandidate: () => pendingCandidate,
    getStats: () => ({
      evaluations,
      commits,
      discards,
      rejectedStale,
      invalidCandidates,
      resets,
    }),

    evaluateForStep(sample: ControllerPreStepSample): CandidateEvaluateOutcome<TState> {
      if (sample.version !== CONTROLLER_CONTRACT_VERSION) {
        invalidCandidates += 1;
        return { ok: false, reason: `Unsupported sample version ${String(sample.version)}.` };
      }
      if (sample.token.generation !== generation || sample.generation !== generation) {
        rejectedStale += 1;
        return {
          ok: false,
          reason: `Stale sample generation ${sample.token.generation}; active controller generation is ${generation}.`,
        };
      }
      evaluations += 1;
      const candidate = options.evaluate(sample, committedState);
      if (candidate.outputMode !== options.outputMode) {
        invalidCandidates += 1;
        return {
          ok: false,
          reason: `Output mode mismatch: expected "${options.outputMode}", got "${candidate.outputMode}".`,
        };
      }
      if (candidate.targetProfileId !== options.targetProfileId) {
        invalidCandidates += 1;
        return {
          ok: false,
          reason: `Profile mismatch: expected "${options.targetProfileId}", got "${candidate.targetProfileId}".`,
        };
      }
      const validation = validateControllerCandidate(candidate, sample.token, options.outputPorts);
      if (!validation.ok) {
        invalidCandidates += 1;
        pendingCandidate = null;
        return validation;
      }
      pendingCandidate = candidate;
      return { ok: true, candidate };
    },

    commitIfAccepted(stepResult: PhysicsStepResult): CandidateCommitOutcome {
      return commitCandidate(pendingCandidate, stepResult);
    },

    commitCandidate(
      candidate: ControllerCandidateResult<TState>,
      stepResult: PhysicsStepResult,
    ): CandidateCommitOutcome {
      return commitCandidate(candidate, stepResult);
    },

    resetForGeneration(nextGeneration: number): void {
      resetToInitial(nextGeneration);
    },
  };
}
