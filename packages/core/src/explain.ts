import { BadluckError } from "./errors.ts";
import type { Trace } from "./types.ts";

/** Why a violation happened. */
export interface Explanation {
  /** One sentence. */
  summary: string;
  /** The causal past of the violation, oldest first. */
  steps: ExplanationStep[];
}

export interface ExplanationStep {
  /** Id of the trace event. */
  event: number;
  t: number;
  node: string | null;
  text: string;
}

/** Tells the story of a trace's violation. */
export function explain(_trace: Trace): Explanation {
  throw new BadluckError("not-implemented", "explain is not implemented yet");
}
