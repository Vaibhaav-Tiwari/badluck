import { BadluckError } from "./errors.ts";
import { describeFault, explain } from "./explain.ts";
import { run } from "./run.ts";
import { type SearchOptions, search } from "./search.ts";
import { shrink } from "./shrink.ts";
import { thrownAt } from "./thrown-at.ts";
import type { AnyScenario, Op, Plan, Trace } from "./types.ts";

export interface CheckOptions extends Pick<SearchOptions, "seed" | "strategy" | "signal"> {
  /** How many plans to try. Default 500. */
  runs?: number;
  /** Try only this plan, as printed in an earlier failure. Nothing is searched or shrunk. */
  plan?: Plan;
  /** Most runs spent on shrinking a failure. Default 5000. */
  shrinkRuns?: number;
}

/** No violation was found in this many runs, which does not mean that there is none. */
export interface CheckResult {
  runs: number;
  /** Runs whose history the linearizability checker gave up on. */
  undecided: number;
}

/** A check of the scenario failed. The message tells the whole story. */
export class ViolationError extends Error {
  /** The shrunk trace. */
  declare readonly trace: Trace;
  /** Whether removing any one fault or operation was tried and made the violation disappear. */
  readonly oneMinimal: boolean;

  constructor(message: string, trace: Trace, oneMinimal: boolean) {
    super(message);
    this.name = "ViolationError";
    // Test runners print the properties of an error, which would bury the message.
    Object.defineProperty(this, "trace", { value: trace, enumerable: false });
    this.oneMinimal = oneMinimal;
  }
}

/**
 * For use in any test runner: searches for a violation and rejects with a readable
 * {@link ViolationError} if there is one.
 *
 * ```ts
 * test("survives bad luck", () => check(scenario, { runs: 500 }));
 * ```
 */
export async function check(
  scenario: AnyScenario,
  options: CheckOptions = {},
): Promise<CheckResult> {
  const { runs = 500, plan, shrinkRuns = 5000, seed, strategy, signal } = options;
  const optional = {
    ...(seed !== undefined && { seed }),
    ...(strategy !== undefined && { strategy }),
    ...(signal !== undefined && { signal }),
  };

  if (plan !== undefined) {
    const trace = await run(scenario, plan);
    if (trace.violation !== null) throw new ViolationError(tell(trace, "", false), trace, false);
    return conclude({ runs: 1, undecided: trace.stats.linearizability === "unknown" ? 1 : 0 });
  }

  let result: CheckResult = { runs: 0, undecided: 0 };
  for await (const progress of search(scenario, { ...optional, maxRuns: runs })) {
    result = { runs: progress.runs, undecided: progress.undecided };
    if (progress.status !== "found") continue;
    const shrinkOptions = { maxRuns: shrinkRuns, ...(signal !== undefined && { signal }) };
    let smallest = { trace: progress.trace, oneMinimal: false };
    for await (const step of shrink(scenario, progress.trace, shrinkOptions)) smallest = step;
    const { trace, oneMinimal } = smallest;
    throw new ViolationError(
      tell(trace, `, found in run ${progress.runs}`, oneMinimal),
      trace,
      oneMinimal,
    );
  }
  return conclude(result);
}

function conclude(result: CheckResult): CheckResult {
  if (result.runs === 0) {
    throw new BadluckError("undecided", "cancelled before the first run, so nothing was checked");
  }
  if (result.undecided === result.runs) {
    throw new BadluckError(
      "undecided",
      "the linearizability checker gave up on the history of every run, so nothing was checked. " +
        "Use fewer operations or clients, or give the model a key().",
    );
  }
  return result;
}

function tell(trace: Trace, found: string, oneMinimal: boolean): string {
  const { plan } = trace;
  const { summary, steps, omitted } = explain(trace);
  const parts = [...plan.ops.map(describeOp), ...plan.faults.map(describeFault)];
  const width = Math.max(...steps.map(({ t }) => String(t).length));
  const place = trace.violation === null ? null : thrownAt(trace.violation);
  return [
    summary,
    ...(place === null ? [] : [`Thrown at ${place}`]),
    "",
    parts.length === 0
      ? `It happens without any operation or fault${found}.`
      : `What it takes${found}${oneMinimal ? " (without any one of these it does not happen)" : ""}:`,
    ...parts.map((part) => `  - ${part}`),
    "",
    `What happened${omitted > 0 ? ` (${omitted} less important steps left out)` : ""}:`,
    ...steps.map(({ t, text }) => `  ${String(t).padStart(width)} ms  ${text}`),
    "",
    "To run exactly this again, use check(scenario, { plan }) with:",
    `const plan = ${JSON.stringify(plan)};`,
    "",
  ].join("\n");
}

/** An operation of a plan, as a sentence without a full stop. */
export function describeOp({ id, client, at, input }: Op): string {
  return `at ${at} ms, ${client} starts ${id}${input === null ? "" : `: ${JSON.stringify(input)}`}`;
}
