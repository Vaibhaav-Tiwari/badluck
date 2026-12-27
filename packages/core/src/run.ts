import { refuseNesting } from "./guard.ts";
import { Simulation } from "./simulation.ts";
import type { AnyScenario, Plan, Trace } from "./types.ts";
import { validatePlan, validateScenario } from "./validate.ts";

export interface RunOptions {
  /** Give up when the trace has this many events. Default 200,000. */
  maxEvents?: number;
}

/**
 * The run before this one. Batches of turns never overlap, but where unhandled rejections arrive
 * late they could not be attributed if several runs were in progress.
 */
let previous: Promise<unknown> = Promise.resolve();

/**
 * Runs a scenario under a plan and returns what happened. The same arguments always give the same
 * trace, as long as the scenario uses nothing but its `Env`.
 *
 * A misbehaving system is a normal result: see `trace.violation`. The promise rejects with a
 * {@link BadluckError} only when there is no trustworthy trace to return.
 *
 * Calls may overlap; they are executed one after the other.
 */
export async function run(
  scenario: AnyScenario,
  plan: Plan,
  options: RunOptions = {},
): Promise<Trace> {
  refuseNesting("run()");
  const { maxEvents = 200_000 } = options;
  if (!(maxEvents > 0)) throw new RangeError("maxEvents must be positive");
  validateScenario(scenario);
  const checkedPlan = validatePlan(scenario, plan);
  const result = previous.then(() => new Simulation(scenario, checkedPlan, maxEvents).run());
  previous = result.catch(() => {});
  return result;
}
