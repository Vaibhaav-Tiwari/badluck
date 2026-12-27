import { Worker } from "node:worker_threads";
import type { Removal, Trace } from "badluck";
import type { Source } from "./load.ts";
import { UsageError } from "./usage-error.ts";
import type { Counts, Job, Message } from "./worker.ts";

/** The simulation or the user's module failed, as opposed to the system under test. */
export class HarnessError extends Error {
  override name = "HarnessError";
  readonly code: string | null;

  constructor(message: string, code: string | null) {
    super(message);
    this.code = code;
  }
}

/** Distance between the seeds of two workers, so that their random plans do not overlap. */
const SEED_STEP = 1_000_000;

export interface Limits {
  /** ms without any sign of life after which a worker counts as stuck. */
  stall: number;
}

/** Runs a job in a thread and resolves with its final message. */
function start(
  job: Job,
  { stall }: Limits,
  onProgress: (message: Message) => void,
): { result: Promise<Message>; stop: () => void } {
  const name = import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js";
  const worker = new Worker(new URL(name, import.meta.url), { workerData: job, stdout: true });
  // What user code prints must not get into our output, which may be parsed.
  worker.stdout.pipe(process.stderr, { end: false });
  const result = new Promise<Message>((resolve, reject) => {
    let watchdog: NodeJS.Timeout;
    const alive = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        reject(
          new HarnessError(
            `nothing happened for ${stall / 1000} s. Is there an infinite loop in the code under ` +
              "test? If single runs just take this long, raise --stall.",
            "stalled",
          ),
        );
        void worker.terminate();
      }, stall);
    };
    alive();
    worker.on("message", (message: Message) => {
      alive();
      if (message.type === "searching" || message.type === "shrinking") onProgress(message);
      else if (message.type === "failed") reject(errorOf(message));
      else resolve(message);
    });
    worker.on("error", (error) => reject(new HarnessError(String(error), null)));
    worker.on("exit", () => {
      clearTimeout(watchdog);
      reject(new HarnessError("the thread running the scenario ended unexpectedly", null));
    });
  });
  return { result, stop: () => void worker.terminate() };
}

function errorOf({ name, code, message, seed }: Extract<Message, { type: "failed" }>): Error {
  if (name === "UsageError") return new UsageError(message);
  return new HarnessError(seed === null ? message : `${message}\n(plan seed ${seed})`, code);
}

export interface SearchOutcome {
  counts: Counts;
  /** The worker's seed and its trace. */
  found: { trace: Trace; seed: number } | null;
}

export async function searchInWorkers(
  source: Source,
  options: { seed: number; runs: number; time: number | null; guided: boolean; workers: number },
  limits: Limits,
  onProgress: (counts: Counts) => void,
): Promise<SearchOutcome> {
  const { seed, runs, workers, time, guided } = options;
  const all: Counts[] = [];
  const total = () => ({
    runs: sum(all.map((c) => c.runs)),
    events: sum(all.map((c) => c.events)),
    // States of different workers overlap, so adding them up would overstate it.
    states: Math.max(0, ...all.map((c) => c.states)),
    undecided: sum(all.map((c) => c.undecided)),
  });
  const share = (i: number) =>
    runs === Number.POSITIVE_INFINITY
      ? runs
      : Math.floor(runs / workers) + (i < runs % workers ? 1 : 0);

  const jobs = Array.from({ length: Math.min(workers, runs) }, (_, i) => {
    all[i] = { runs: 0, events: 0, states: 0, undecided: 0 };
    const workerSeed = seed + i * SEED_STEP;
    const job: Job = { do: "search", source, seed: workerSeed, runs: share(i), time, guided };
    const { result, stop } = start(job, limits, (message) => {
      if (message.type !== "searching") return;
      all[i] = message.counts;
      onProgress(total());
    });
    return { result, stop, seed: workerSeed, i };
  });
  try {
    // The first to find something wins; otherwise wait for all.
    const found = await new Promise<SearchOutcome["found"]>((resolve, reject) => {
      const finished = jobs.map(async ({ result, seed, i }) => {
        const message = await result;
        if (message.type !== "searched") return;
        all[i] = message.counts;
        if (message.trace !== null) resolve({ trace: message.trace, seed });
      });
      Promise.all(finished).then(() => resolve(null), reject);
    });
    return { counts: total(), found };
  } finally {
    for (const { stop, result } of jobs) {
      result.catch(() => {});
      stop();
    }
  }
}

export async function shrinkInWorker(
  source: Source,
  trace: Trace,
  limits: Limits,
  onProgress: (runs: number, parts: number) => void,
): Promise<{ trace: Trace; oneMinimal: boolean; removals: Removal[] }> {
  const { result, stop } = start({ do: "shrink", source, trace }, limits, (message) => {
    if (message.type === "shrinking") onProgress(message.runs, message.parts);
  });
  let interrupt = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    interrupt = () => reject(new HarnessError("it was interrupted", "interrupted"));
  });
  process.once("SIGINT", interrupt);
  try {
    return (await Promise.race([result, interrupted])) as Extract<Message, { type: "shrunk" }>;
  } finally {
    process.removeListener("SIGINT", interrupt);
    result.catch(() => {});
    stop();
  }
}

export async function replayInWorker(
  source: Source,
  trace: Trace,
  limits: Limits,
): Promise<{ trace: Trace; reproduced: boolean }> {
  const { result, stop } = start({ do: "replay", source, trace }, limits, () => {});
  try {
    return (await result) as Extract<Message, { type: "replayed" }>;
  } finally {
    // The user's module may keep the thread alive, for example with a timer.
    stop();
  }
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}
