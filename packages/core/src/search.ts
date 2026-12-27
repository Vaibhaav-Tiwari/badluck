import { BadluckError } from "./errors.ts";
import { makePlan } from "./plan.ts";
import { Random } from "./random.ts";
import { replay } from "./replay.ts";
import { run } from "./run.ts";
import { coverageOf } from "./search-coverage.ts";
import type { AnyScenario, Fault, MessageKey, Plan, Range, Trace } from "./types.ts";

export interface SearchOptions {
  /** First seed; the search is a function of it. Default 1. */
  seed?: number;
  /** Stop after this many runs, at least 1. `Infinity` goes on until `signal`. Default 1000. */
  maxRuns?: number;
  /** `guided` (the default) mutates plans that reached new states; `random` only draws fresh ones. */
  strategy?: "guided" | "random";
  /** Checked between runs. */
  signal?: AbortSignalLike;
}

/** The part of `AbortSignal` that is needed, so that the engine does not depend on DOM types. */
export interface AbortSignalLike {
  readonly aborted: boolean;
}

/** Emitted as the search goes. The last one is `found` or `exhausted`. */
export type Progress = {
  /** Runs so far. */
  runs: number;
  /** Trace events so far, over all runs. */
  events: number;
  /** Distinct abstract states seen so far. */
  states: number;
  /** Runs whose history the linearizability checker gave up on. They are neither good nor bad. */
  undecided: number;
} & (
  | { status: "searching"; plan: Plan }
  /** Replayed with the same hash before being reported. */
  | { status: "found"; trace: Trace }
  /** Nothing found within these bounds. This is not evidence that nothing exists. */
  | { status: "exhausted" }
);

/** Fresh random plans before guidance starts. */
const WARM_UP = 10;
/** Share of fresh random plans afterwards. */
const FRESH = 0.25;
/** Plans kept for mutation. */
const MAX_CORPUS = 300;

/**
 * Looks for a plan that violates one of the scenario's checks.
 *
 * Random plans use the seeds `seed`, `seed + 1`... Because message faults must name messages, they
 * pick from those seen in the previous random run, and the first run has none.
 *
 * Rejects if a run does, with the plan attached to the error, or if a violation cannot be
 * reproduced.
 */
export async function* search(
  scenario: AnyScenario,
  options: SearchOptions = {},
): AsyncGenerator<Progress, void, void> {
  const { seed = 1, maxRuns = 1000, strategy = "guided", signal } = options;
  // `runs < NaN` is false: the search would end at once and look like a clean one.
  const isCount = Number.isInteger(maxRuns) || maxRuns === Number.POSITIVE_INFINITY;
  if (!isCount || maxRuns < 1) {
    throw new RangeError(`maxRuns must be a whole number of at least 1, not ${maxRuns}`);
  }
  const planner = new Planner(scenario, seed);
  const covered = new Set<number>();
  const totals = { runs: 0, events: 0, states: 0, undecided: 0 };

  while (totals.runs < maxRuns && signal?.aborted !== true) {
    const next = strategy === "guided" ? planner.guided() : planner.fresh();
    const trace = await attempt(scenario, next.plan);
    totals.runs++;
    totals.events += trace.events.length;
    if (trace.stats.linearizability === "unknown") totals.undecided++;
    for (const item of coverageOf(trace)) covered.add(item);
    const isNew = covered.size > totals.states;
    totals.states = covered.size;

    if (trace.violation !== null) {
      await replay(scenario, trace);
      yield { ...totals, status: "found", trace };
      return;
    }
    planner.learn(next, trace, isNew);
    yield { ...totals, status: "searching", plan: trace.plan };
  }
  yield { ...totals, status: "exhausted" };
}

async function attempt(scenario: AnyScenario, plan: Plan): Promise<Trace> {
  try {
    return await run(scenario, plan);
  } catch (error) {
    if (error instanceof BadluckError) error.plan = plan;
    throw error;
  }
}

interface Candidate {
  plan: Plan;
  isFresh: boolean;
}

/** A plan worth changing, and what is known about its run. */
interface Specimen {
  plan: Plan;
  messages: MessageKey[];
  /** When something happened on each node. */
  moments: { node: string | null; t: number }[];
  picks: number;
}

class Planner {
  readonly #scenario: AnyScenario;
  readonly #random: Random;
  readonly #usesMessages: boolean;
  readonly #window: Range;
  #nextSeed: number;
  #made = 0;
  #messages: MessageKey[] = [];
  readonly #corpus: Specimen[] = [];

  constructor(scenario: AnyScenario, seed: number) {
    this.#scenario = scenario;
    this.#random = new Random(seed, "search");
    this.#nextSeed = seed;
    const { drop, delay, duplicate, window = [0, scenario.duration] } = scenario.faults;
    this.#usesMessages = [drop, delay, duplicate].some((limit) => (limit?.max ?? 0) > 0);
    this.#window = [window[0], Math.min(window[1], scenario.duration - 0.001)];
  }

  fresh(): Candidate {
    this.#made++;
    const plan = makePlan(this.#scenario, this.#nextSeed++, { messages: this.#messages });
    return { plan, isFresh: true };
  }

  guided(): Candidate {
    const explore = this.#made < WARM_UP || this.#random.next() < FRESH;
    if (explore || this.#corpus.length === 0) return this.fresh();
    this.#made++;
    // Of two, the one that was used less, or else the newer one.
    const a = this.#random.int(0, this.#corpus.length - 1);
    const b = this.#random.int(0, this.#corpus.length - 1);
    const [older, newer] = [this.#corpus[Math.min(a, b)]!, this.#corpus[Math.max(a, b)]!];
    const parent = older.picks < newer.picks ? older : newer;
    parent.picks++;
    let plan = parent.plan;
    for (let n = this.#random.int(1, 3); n > 0; n--) plan = this.#mutate(plan, parent);
    return { plan, isFresh: false };
  }

  learn({ isFresh }: Candidate, trace: Trace, isNew: boolean): void {
    if (isFresh) this.#messages = this.#messagesOf(trace);
    if (!isNew) return;
    this.#corpus.push({
      plan: trace.plan,
      messages: this.#messagesOf(trace),
      moments: trace.events.map(({ node, t }) => ({ node, t })),
      picks: 0,
    });
    if (this.#corpus.length > MAX_CORPUS) {
      const mostUsed = Math.max(...this.#corpus.map(({ picks }) => picks));
      this.#corpus.splice(
        this.#corpus.findIndex(({ picks }) => picks === mostUsed),
        1,
      );
    }
  }

  #messagesOf(trace: Trace): MessageKey[] {
    if (!this.#usesMessages) return [];
    return trace.events.flatMap((event) => (event.kind === "send" ? [event.key] : []));
  }

  #pick<T>(items: readonly T[]): T | undefined {
    return items[this.#random.int(0, items.length - 1)];
  }

  #mutate(plan: Plan, parent: Specimen): Plan {
    const { faults } = plan;
    const swap = (old: Fault, next: Fault) => ({
      ...plan,
      faults: faults.map((fault) => (fault === old ? { ...next, id: old.id } : fault)),
    });
    const victim = this.#pick(faults);
    switch (this.#random.int(0, 7)) {
      case 0:
      case 1:
        return this.#add(plan, this.#draw(parent));
      case 2:
        return { ...plan, faults: faults.filter((fault) => fault !== victim) };
      case 3: {
        // The same kind of fault with other details.
        const other = this.#draw(parent).filter(({ kind }) => kind === victim?.kind);
        return other.length === 0 ? plan : swap(victim!, this.#pick(other)!);
      }
      case 4:
      case 5: {
        // When something is going on is a better moment than any other.
        if (victim === undefined || !("at" in victim)) return plan;
        const near = parent.moments.filter(
          ({ node }) => !("node" in victim) || node === victim.node || node === null,
        );
        const at = (this.#pick(near)?.t ?? victim.at) + this.#random.int(0, 3000) / 1000;
        return swap(victim, { ...victim, at: this.#clamp(at) });
      }
      case 6: {
        const seed = this.#random.uint32();
        // Half of the time only chance changes, half of the time only the workload.
        if (this.#random.next() < 0.5) return { ...plan, seed };
        return { ...plan, ops: makePlan(this.#scenario, seed).ops };
      }
      default:
        return this.#add(plan, this.#pick(this.#corpus)!.plan.faults);
    }
  }

  #clamp(at: number): number {
    const inside = Math.min(Math.max(at, this.#window[0]), this.#window[1]);
    return Math.round(inside * 1000) / 1000;
  }

  /** Some random faults that fit the scenario. */
  #draw(parent: Specimen): Fault[] {
    const seed = this.#random.uint32();
    return makePlan(this.#scenario, seed, { messages: parent.messages }).faults;
  }

  /** Adds one of the faults for which the budget has room. */
  #add(plan: Plan, from: readonly Fault[]): Plan {
    const hasRoom = ({ kind }: Fault) =>
      plan.faults.filter((fault) => fault.kind === kind).length <
      (this.#scenario.faults[kind]?.max ?? 0);
    const extra = this.#pick(from.filter(hasRoom));
    if (extra === undefined) return plan;
    const taken = new Set(plan.faults.map(({ id }) => id));
    let n = 1;
    while (taken.has(`${extra.kind}${n}`)) n++;
    return { ...plan, faults: [...plan.faults, { ...extra, id: `${extra.kind}${n}` }] };
  }
}
