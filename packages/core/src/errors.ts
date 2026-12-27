import type { Plan } from "./types.ts";

/** What went wrong with the simulation itself, as opposed to the system under test. */
export type ErrorCode =
  /** The plan is malformed or does not fit the scenario. */
  | "invalid-plan"
  | "invalid-scenario"
  /** Simulated code used something real, such as `Date.now()`. The trace cannot be trusted. */
  | "escape"
  /** Simulated code produced too many events, or time stopped advancing. */
  | "runaway"
  /** A promise rejected and nobody was there to handle it. */
  | "unhandled-rejection"
  /** An invariant, `tag` or `workload` function threw. */
  | "scenario-threw"
  /** `run` was called from inside a run. */
  | "nested-run"
  /** Running the same plan again did not do the same thing. */
  | "divergence"
  /** `check` found no violation, but the linearizability checker never reached a verdict. */
  | "undecided";

/** Thrown when a run could not produce a trustworthy trace. */
export class BadluckError extends Error {
  readonly code: ErrorCode;
  /** Set by `search`: the plan it was running. */
  plan?: Plan;

  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BadluckError";
    this.code = code;
  }
}

/** Throw this from `scenario.client` when the operation may or may not have taken effect. */
export class Indeterminate extends Error {
  constructor(message = "outcome unknown") {
    super(message);
    this.name = "Indeterminate";
  }
}

/** `ClientEnv.request` got no answer in time. The request may still have been processed. */
export class RequestTimeout extends Indeterminate {
  constructor(message = "request timed out") {
    super(message);
    this.name = "RequestTimeout";
  }
}
