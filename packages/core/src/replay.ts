import { BadluckError } from "./errors.ts";
import { canonicalEvent } from "./hash.ts";
import { type RunOptions, run } from "./run.ts";
import type { AnyScenario, Trace } from "./types.ts";

/**
 * Runs the trace's plan again and checks that the same thing happens. Rejects with a
 * `BadluckError` of code `divergence`, naming the first event that differs, if it does not.
 *
 * Divergence means the scenario depends on something besides its plan, or has changed since the
 * trace was recorded.
 */
export async function replay(
  scenario: AnyScenario,
  trace: Trace,
  options?: RunOptions,
): Promise<Trace> {
  const again = await run(scenario, trace.plan, options);
  if (again.hash === trace.hash) return again;

  const expected = trace.events.map(canonicalEvent);
  const actual = again.events.map(canonicalEvent);
  const index = expected.findIndex((event, i) => event !== actual[i]);
  const at = index === -1 ? expected.length : index;
  const difference =
    index === -1 && actual.length === expected.length
      ? "the events are the same, but the history, the violation or the recorded hash is not"
      : `first difference at event ${at}:\n  recorded: ${expected[at] ?? "(nothing)"}\n` +
        `  now:      ${actual[at] ?? "(nothing)"}`;
  throw new BadluckError(
    "divergence",
    `Running "${scenario.name}" again with the same plan did something else; ${difference}\n` +
      "Either the code changed, or it depends on something outside its Env. A common cause is a " +
      "module-level variable that keeps its value from one run to the next.",
  );
}
