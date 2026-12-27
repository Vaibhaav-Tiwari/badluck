import { BadluckError } from "./errors.ts";
import type { AbortSignalLike } from "./search.ts";
import type { AnyScenario, Trace } from "./types.ts";

export interface ShrinkOptions {
  /** Stop after this many runs, keeping the best result so far. */
  maxRuns?: number;
  signal?: AbortSignalLike;
}

/** Emitted for every simplification that kept the violation. The last one has phase `done`. */
export interface ShrinkStep {
  phase: "freeze" | "minimize" | "simplify" | "verify" | "done";
  /** The smallest failing trace so far. */
  trace: Trace;
  runs: number;
  /** What this step did, in words. */
  note: string;
  /** `true` only if removing each remaining fault and op was tried and lost the violation. */
  oneMinimal: boolean;
}

/** Reduces a failing trace to the few faults and operations that matter. */
export function shrink(
  _scenario: AnyScenario,
  _trace: Trace,
  _options?: ShrinkOptions,
): AsyncIterable<ShrinkStep> {
  throw new BadluckError("not-implemented", "shrink is not implemented yet");
}
