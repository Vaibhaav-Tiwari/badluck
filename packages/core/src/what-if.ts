import { BadluckError } from "./errors.ts";
import type { AnyScenario, Fault, Trace } from "./types.ts";

/** One change to a plan. */
export type PlanEdit =
  | { kind: "add-fault"; fault: Fault }
  | { kind: "remove-fault"; id: string }
  | { kind: "remove-op"; id: string };

/** Runs the trace's plan again with one thing changed. */
export async function whatIf(
  _scenario: AnyScenario,
  _trace: Trace,
  _edit: PlanEdit,
): Promise<Trace> {
  throw new BadluckError("not-implemented", "whatIf is not implemented yet");
}
