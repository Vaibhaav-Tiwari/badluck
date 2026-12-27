import { exhibits } from "@badluck/museum";
import type { AnyScenario, Plan, Trace } from "badluck";
import * as badluck from "badluck";
import { CodeError, loadModules } from "./compile.ts";
import type { Job, Report, Target } from "./protocol.ts";

type Evaluate = Parameters<typeof loadModules>[2];

/** At most this many progress reports per second. People cannot read more, and it costs runs. */
const REPORT_EVERY = 80;

/** Executes one job. Runs in the sandbox, next to code that may be hostile or merely broken. */
export async function execute(
  id: number,
  job: Job,
  evaluate: Evaluate,
  post: (report: Report) => void,
  now: () => number,
): Promise<void> {
  try {
    await dispatch(id, job, scenarioOf(job.target, evaluate), post, now);
  } catch (error) {
    post({ type: "failed", job: id, ...explainError(error) });
  }
}

async function dispatch(
  job: number,
  spec: Job,
  scenario: AnyScenario,
  post: (report: Report) => void,
  now: () => number,
): Promise<void> {
  const sendTrace = (trace: Trace) => post({ type: "trace", job, trace });
  switch (spec.kind) {
    case "run": {
      const { maxEvents = 50_000 } = spec;
      sendTrace(await badluck.run(scenario, spec.plan, { maxEvents }));
      return;
    }
    case "what-if":
      sendTrace(await badluck.run(scenario, badluck.editPlan(spec.plan, spec.edits)));
      return;
    case "search": {
      let reported = Number.NEGATIVE_INFINITY;
      const { seed, maxRuns } = spec;
      for await (const progress of badluck.search(scenario, { seed, maxRuns })) {
        const { runs, events, states, undecided } = progress;
        const tally = { runs, events, states, undecided };
        if (progress.status === "found") {
          post({ type: "searching", job, ...tally, plan: progress.trace.plan });
          sendTrace(progress.trace);
        } else if (progress.status === "exhausted") {
          post({ type: "exhausted", job, ...tally });
        } else if (now() - reported >= REPORT_EVERY) {
          reported = now();
          post({ type: "searching", job, ...tally, plan: progress.plan });
        }
      }
      post({ type: "done", job });
      return;
    }
    case "shrink": {
      const trace = await badluck.run(scenario, spec.plan);
      if (trace.violation === null) {
        throw new Error("this plan does not break the program, so there is nothing to shrink");
      }
      let last: Trace = trace;
      for await (const step of badluck.shrink(scenario, trace, { maxRuns: spec.maxRuns })) {
        const { phase, runs, note, oneMinimal } = step;
        last = step.trace;
        post({ type: "shrinking", job, phase, runs, note, oneMinimal, plan: last.plan });
      }
      sendTrace(last);
      post({ type: "done", job });
    }
  }
}

function scenarioOf(target: Target, evaluate: Evaluate): AnyScenario {
  const { exhibit: slug, sources, variant } = target;
  const exhibit = exhibits.find((e) => e.slug === slug);
  if (exhibit === undefined) throw new Error(`there is no exhibit "${slug}"`);
  if (sources === null) return exhibit[variant];

  const load = loadModules(sources, { badluck }, evaluate);
  const pick = (file: string, name: string) => {
    const value = load(`exhibits/${slug}/${file}`)[name];
    if (value === undefined) throw new CodeError(`${file} has to export "${name}"`);
    return value;
  };
  const program = pick(`${variant}.ts`, exhibit.program);
  const scenario = pick("scenario.ts", "scenario");
  if (typeof scenario !== "function") throw new CodeError('"scenario" has to be a function');
  return scenario(program);
}

function explainError(error: unknown): { code: string; message: string } {
  if (error instanceof badluck.BadluckError) return { code: error.code, message: error.message };
  if (error instanceof CodeError) return { code: "code", message: error.message };
  if (error instanceof Error) return { code: "error", message: `${error.name}: ${error.message}` };
  return { code: "error", message: String(error) };
}

export type { Plan };
