import harnessUrl from "virtual:harness";
import type { Plan, Trace } from "badluck";
import { BadInput, parseJson, parsePlan, parseTrace } from "../model/parse.ts";
import type { Job, Tally } from "./protocol.ts";

/** What a job tells while it runs, after checking. */
export type Update =
  | ({ type: "searching"; plan: Plan } & Tally)
  | ({ type: "exhausted" } & Tally)
  | { type: "trace"; trace: Trace }
  | {
      type: "shrinking";
      phase: string;
      runs: number;
      note: string;
      oneMinimal: boolean;
      plan: Plan;
    };

/** A job ended without a result. `code` is one of the engine's, or one of ours below. */
export class JobError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Without any sign of life for this long, the code is stuck and gets killed. */
const PATIENCE = 6000;
const START_PATIENCE = 15_000;

let harness: Promise<string> | undefined;
function loadHarness(): Promise<string> {
  harness ??= fetch(harnessUrl).then((response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
  });
  harness.catch(() => {
    harness = undefined;
  });
  return harness;
}

interface Pending {
  id: number;
  onUpdate: (update: Update) => void;
  resolve: () => void;
  reject: (error: Error) => void;
  /** Whether a trace is the whole answer. */
  single: boolean;
}

/**
 * Runs jobs in a worker, in an iframe that has no origin and no network. Simulated code can loop
 * forever or try to do harm, so nothing it says is taken at face value, and it can be killed at
 * any time.
 *
 * One job at a time: starting another one kills whatever is still running.
 */
export class Engine {
  #frame: HTMLIFrameElement | null = null;
  #port: MessagePort | null = null;
  #ready: Promise<void> | null = null;
  #signalReady: (() => void) | null = null;
  #failStart: ((error: Error) => void) | null = null;
  #pending: Pending | null = null;
  #jobs = 0;
  #watchdog: ReturnType<typeof setTimeout> | undefined;

  /** Resolves when the job is over; what it found arrives through `onUpdate`. */
  async execute(job: Job, onUpdate: (update: Update) => void): Promise<void> {
    if (this.#pending !== null) this.kill();
    const id = ++this.#jobs;
    try {
      await this.#start();
    } catch (error) {
      // Unless something else was started since.
      if (id === this.#jobs) this.kill();
      throw error;
    }
    if (id !== this.#jobs) throw new JobError("stopped", "Stopped.");
    return new Promise((resolve, reject) => {
      const single = job.kind === "run" || job.kind === "what-if";
      this.#pending = { id, onUpdate, resolve, reject, single };
      this.#watch(PATIENCE);
      this.#port!.postMessage({ type: "job", id, job });
    });
  }

  /** For jobs whose answer is one trace. */
  async trace(job: Job): Promise<Trace> {
    let trace: Trace | undefined;
    await this.execute(job, (update) => {
      if (update.type === "trace") trace = update.trace;
    });
    if (trace === undefined) throw new JobError("error", "The run ended without a trace.");
    return trace;
  }

  /** Ends everything at once, whatever the code is doing. */
  kill(reason = new JobError("stopped", "Stopped.")): void {
    clearTimeout(this.#watchdog);
    // Ask first: the frame ends the worker itself. Removing the frame does it in any case.
    this.#port?.postMessage({ type: "stop" });
    this.#port?.close();
    this.#frame?.remove();
    this.#failStart?.(reason);
    this.#frame = this.#port = this.#ready = this.#signalReady = this.#failStart = null;
    const pending = this.#pending;
    this.#pending = null;
    this.#jobs++;
    pending?.reject(reason);
  }

  #start(): Promise<void> {
    this.#ready ??= this.#open();
    return this.#ready;
  }

  async #open(): Promise<void> {
    const started = new Promise<void>((resolve, reject) => {
      this.#signalReady = resolve;
      this.#failStart = reject;
    });
    /** Waits, but no longer than until someone kills this attempt. */
    const unlessKilled = <T>(step: Promise<T>) => Promise.race([step, started.then(() => step)]);

    const code = await unlessKilled(
      loadHarness().catch(() => {
        const message = "The engine could not be loaded. Check the connection and retry.";
        throw new JobError("load", message);
      }),
    );
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.title = "Sandbox for simulated programs";
    frame.hidden = true;
    frame.src = "sandbox.html";
    this.#frame = frame;
    this.#watchdog = setTimeout(() => {
      this.kill(new JobError("load", "The sandbox did not start. This browser may not allow it."));
    }, START_PATIENCE);
    const loaded = new Promise((resolve) => {
      frame.addEventListener("load", resolve, { once: true });
    });
    document.body.append(frame);
    await unlessKilled(loaded);
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => this.#receive(data);
    this.#port = port1;
    // The frame has no origin to name. Nothing in this message is secret.
    frame.contentWindow!.postMessage({ type: "start", code }, "*", [port2]);
    await started;
    clearTimeout(this.#watchdog);
  }

  #watch(patience: number): void {
    clearTimeout(this.#watchdog);
    this.#watchdog = setTimeout(() => {
      this.kill(
        new JobError(
          "stuck",
          `Stopped after ${patience / 1000} seconds without progress. Look for a loop that never ends.`,
        ),
      );
    }, patience);
  }

  #receive(data: unknown): void {
    try {
      this.#handle(data);
    } catch (error) {
      const message = error instanceof BadInput ? error.message : "unknown";
      this.kill(new JobError("garbled", `The sandbox sent something unreadable: ${message}.`));
    }
  }

  #handle(data: unknown): void {
    if (typeof data !== "string") throw new BadInput("not text");
    const report = parseJson(data) as Record<string, unknown> | null;
    if (typeof report !== "object" || report === null) throw new BadInput("not a report");
    if (report.type === "ready") {
      this.#signalReady?.();
      return;
    }
    if (report.type === "crashed") {
      this.kill(new JobError("crashed", text(report.message, 2000)));
      return;
    }
    const pending = this.#pending;
    if (pending === null || report.job !== pending.id) return;
    this.#watch(PATIENCE);
    const { onUpdate } = pending;
    const finish = () => {
      clearTimeout(this.#watchdog);
      this.#pending = null;
    };
    switch (report.type) {
      case "searching":
        onUpdate({ type: "searching", ...counts(report), plan: parsePlan(report.plan) });
        break;
      case "exhausted":
        onUpdate({ type: "exhausted", ...counts(report) });
        break;
      case "shrinking":
        onUpdate({
          type: "shrinking",
          phase: text(report.phase, 20),
          runs: count(report.runs),
          note: text(report.note, 500),
          oneMinimal: report.oneMinimal === true,
          plan: parsePlan(report.plan),
        });
        break;
      case "trace":
        onUpdate({ type: "trace", trace: parseTrace(report.trace) });
        if (pending.single) {
          finish();
          pending.resolve();
        }
        break;
      case "done":
        finish();
        pending.resolve();
        break;
      case "failed":
        finish();
        pending.reject(new JobError(text(report.code, 40), text(report.message, 4000)));
        break;
      default:
        throw new BadInput("unknown kind of report");
    }
  }
}

function count(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new BadInput("not a count");
  return value as number;
}
function counts({ runs, events, states, undecided }: Record<string, unknown>): Tally {
  return {
    runs: count(runs),
    events: count(events),
    states: count(states),
    undecided: count(undecided),
  };
}
function text(value: unknown, limit: number): string {
  if (typeof value !== "string") throw new BadInput("not text");
  return value.slice(0, limit);
}
