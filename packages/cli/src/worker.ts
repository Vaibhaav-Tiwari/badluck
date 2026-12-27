// Runs user code away from the main thread, which can then notice and end infinite loops.
import { performance } from "node:perf_hooks";
import { parentPort, workerData } from "node:worker_threads";
import type { Progress, Removal, Trace } from "badluck";
import { load, type Source } from "./load.ts";

export type Job = { source: Source } & (
  | { do: "search"; seed: number; runs: number; time: number | null; guided: boolean }
  | { do: "shrink"; trace: Trace }
  | { do: "replay"; trace: Trace }
);

export type Counts = Pick<Progress, "runs" | "events" | "states" | "undecided">;

export type Message =
  | { type: "searching"; counts: Counts }
  | { type: "searched"; counts: Counts; trace: Trace | null }
  | { type: "shrinking"; runs: number; parts: number }
  | { type: "shrunk"; trace: Trace; oneMinimal: boolean; removals: Removal[] }
  | { type: "replayed"; trace: Trace; reproduced: boolean }
  | { type: "failed"; name: string; code: string | null; message: string; seed: number | null };

const port = parentPort!;
const job = workerData as Job;
const post = (message: Message) => port.postMessage(message);
/** Often enough for a person to see that something is going on. */
const INTERVAL = 100;

try {
  await work();
} catch (error) {
  const { name, code, message, stack, plan } = error as Error & {
    code?: string;
    plan?: { seed: number };
  };
  const isOurs = name === "BadluckError" || name === "UsageError";
  post({
    type: "failed",
    name: name ?? "Error",
    code: code ?? null,
    message: isOurs ? message : (stack ?? String(error)),
    seed: plan?.seed ?? null,
  });
}
port.close();

async function work(): Promise<void> {
  const { engine, scenario } = await load(job.source);
  let posted = performance.now();
  const isDue = () => {
    const now = performance.now();
    if (now - posted < INTERVAL) return false;
    posted = now;
    return true;
  };

  if (job.do === "search") {
    const deadline = job.time === null ? Number.POSITIVE_INFINITY : posted + job.time;
    const signal = {
      get aborted() {
        return performance.now() >= deadline;
      },
    };
    const strategy = job.guided ? "guided" : "random";
    const options = { seed: job.seed, maxRuns: job.runs, strategy, signal } as const;
    for await (const progress of engine.search(scenario, options)) {
      const { runs, events, states, undecided } = progress;
      const counts = { runs, events, states, undecided };
      if (progress.status === "searching") {
        if (isDue()) post({ type: "searching", counts });
        continue;
      }
      const trace = progress.status === "found" ? progress.trace : null;
      post({ type: "searched", counts, trace });
    }
  } else if (job.do === "shrink") {
    const { ops, faults } = job.trace.plan;
    let parts = ops.length + faults.length;
    let runs = 0;
    // Looked at before each run, also if none of them helps, which can go on for long.
    const signal = {
      get aborted() {
        if (isDue()) post({ type: "shrinking", runs, parts });
        return false;
      },
    };
    for await (const step of engine.shrink(scenario, job.trace, { signal })) {
      const { trace, oneMinimal, removals } = step;
      runs = step.runs;
      parts = trace.plan.ops.length + trace.plan.faults.length;
      if (step.phase === "done") post({ type: "shrunk", trace, oneMinimal, removals });
    }
  } else {
    // Twice, to tell changed code from code that depends on something outside the simulation.
    const trace = await engine.replay(scenario, await engine.run(scenario, job.trace.plan));
    post({ type: "replayed", trace, reproduced: trace.hash === job.trace.hash });
  }
}
