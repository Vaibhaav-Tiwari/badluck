import { BadluckError } from "./errors.ts";
import type { AnyScenario, Plan, Trace } from "./types.ts";

export interface SearchOptions {
  /** First seed; the search is a function of it. Default 1. */
  seed?: number;
  /** Stop after this many runs. */
  maxRuns?: number;
  /** `guided` mutates plans that reached new states; `random` only draws fresh ones. */
  strategy?: "guided" | "random";
  signal?: AbortSignalLike;
}

/** The part of `AbortSignal` that is needed, so that the engine does not depend on DOM types. */
export interface AbortSignalLike {
  readonly aborted: boolean;
}

/** Emitted as the search goes. The last one is `found` or `exhausted`. */
export type Progress = {
  /** Runs so far. */
  runs: number;
  /** Trace events so far, over all runs. */
  events: number;
  /** Distinct abstract states seen so far. */
  states: number;
} & (
  | { status: "searching"; plan: Plan }
  /** Replayed with the same hash before being reported. */
  | { status: "found"; trace: Trace }
  /** Nothing found within these bounds. This is not evidence that nothing exists. */
  | { status: "exhausted" }
);

/** Looks for a plan that violates one of the scenario's checks. */
export function search(_scenario: AnyScenario, _options?: SearchOptions): AsyncIterable<Progress> {
  throw new BadluckError("not-implemented", "search is not implemented yet");
}
