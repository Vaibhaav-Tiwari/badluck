import { BadluckError } from "./errors.ts";
import { replay } from "./replay.ts";
import { run } from "./run.ts";
import type { AbortSignalLike } from "./search.ts";
import { thrownAt } from "./thrown-at.ts";
import type { AnyScenario, Fault, Op, Plan, Trace, TraceEvent, Violation } from "./types.ts";

export interface ShrinkOptions {
  /** Stop after this many runs, keeping the best result so far. Default 5000. */
  maxRuns?: number;
  signal?: AbortSignalLike;
}

/** Emitted for every simplification that kept the violation. The last one has phase `done`. */
export interface ShrinkStep {
  phase: "freeze" | "minimize" | "simplify" | "verify" | "done";
  /** The smallest failing trace so far. */
  trace: Trace;
  runs: number;
  /** What this step did, in words. */
  note: string;
  /** `true` only if removing each remaining fault and op was tried and lost the violation. */
  oneMinimal: boolean;
  /**
   * What happened when each remaining fault or op was removed, faults first. Complete if
   * `oneMinimal`; otherwise it has what was tried before the shrinker had to stop.
   */
  removals: Removal[];
}

/** The outcome of running the shrunk plan without one of its parts. */
export interface Removal {
  element: "fault" | "op";
  id: string;
  /**
   * `passed`: no violation. `other-violation`: a different check failed. In both cases the element
   * is needed. `undecided`: the linearizability checker gave up. `error`: the run gave no
   * trustworthy trace. These two leave open whether it is needed.
   */
  outcome: "passed" | "other-violation" | "undecided" | "error";
  /** The other violation or the error, in words. Empty if there is nothing to add. */
  detail: string;
}

/**
 * Reduces a failing trace to the few faults and operations that matter, always keeping the same
 * violation: same kind, same name and, for exceptions, thrown at the same place.
 *
 * 1. `freeze`: turns random latency, loss and duplication into explicit faults.
 * 2. `minimize`: delta debugging over faults and operations.
 * 3. `simplify`: rounder times, shorter durations, weaker faults.
 * 4. `verify`: removes each remaining part once more. If one turns out to be unnecessary, because
 *    simplifying changed what matters, or because it only made the number in the name of a message
 *    fit, it goes back to 2.
 */
export async function* shrink(
  scenario: AnyScenario,
  trace: Trace,
  options: ShrinkOptions = {},
): AsyncGenerator<ShrinkStep, void, void> {
  if (trace.violation === null) {
    throw new BadluckError("invalid-plan", "there is no violation in this trace to shrink");
  }
  yield* new Shrinker(scenario, trace, trace.violation, options).shrink();
}

interface Element {
  element: Removal["element"];
  id: string;
}

type Attempt =
  | { same: true; trace: Trace }
  | ({ same: false; trace: Trace | null } & Omit<Removal, "element" | "id">);

class Shrinker {
  readonly #scenario: AnyScenario;
  #violation: Violation;
  readonly #maxRuns: number;
  readonly #maxEvents: number;
  readonly #signal: AbortSignalLike | undefined;
  #best: Trace;
  #runs = 0;
  /** Plans known not to have the violation. */
  readonly #rejected = new Set<string>();

  constructor(
    scenario: AnyScenario,
    trace: Trace,
    violation: Violation,
    { maxRuns = 5000, signal }: ShrinkOptions,
  ) {
    this.#scenario = scenario;
    this.#violation = violation;
    this.#maxRuns = maxRuns;
    // A candidate that runs away is not worth waiting for.
    this.#maxEvents = Math.max(20_000, trace.events.length * 10);
    this.#signal = signal;
    this.#best = trace;
  }

  async *shrink(): AsyncGenerator<ShrinkStep, void, void> {
    this.#runs++;
    this.#best = await replay(this.#scenario, this.#best);
    // A trace from a file has no stack, or one of other code positions.
    this.#violation = this.#best.violation!;
    yield* this.#freeze();
    let removals: Removal[] = [];
    for (;;) {
      yield* this.#minimize();
      yield* this.#simplify();
      const verdict = await this.#verify();
      removals = verdict.removals;
      if (verdict.unneeded === null) break;
      this.#best = verdict.unneeded.trace;
      yield this.#step("verify", `${verdict.unneeded.id} is no longer needed`);
    }
    const parts = elementsOf(this.#best.plan);
    const settled = removals.filter(
      (r) => r.outcome === "passed" || r.outcome === "other-violation",
    );
    const oneMinimal = settled.length === parts.length;
    const note = oneMinimal
      ? "without any one of the remaining parts, the violation does not happen"
      : removals.length === parts.length
        ? "for some of the remaining parts it is not known whether they are needed"
        : "stopped early, so some of the remaining parts may not be needed";
    yield { ...this.#step("done", note), oneMinimal, removals };
  }

  #step(phase: ShrinkStep["phase"], note: string): ShrinkStep {
    return { phase, trace: this.#best, runs: this.#runs, note, oneMinimal: false, removals: [] };
  }

  get #stopped(): boolean {
    return this.#runs >= this.#maxRuns || this.#signal?.aborted === true;
  }

  /** Runs a plan. Must not be called once `#stopped`. */
  async #attempt(plan: Plan): Promise<Attempt> {
    this.#runs++;
    let trace: Trace;
    try {
      trace = await run(this.#scenario, plan, { maxEvents: this.#maxEvents });
    } catch (error) {
      if (!(error instanceof BadluckError)) throw error;
      return { same: false, trace: null, outcome: "error", detail: error.message };
    }
    const { violation } = trace;
    if (violation === null) {
      const undecided = trace.stats.linearizability === "unknown";
      return { same: false, trace, outcome: undecided ? "undecided" : "passed", detail: "" };
    }
    if (isSame(violation, this.#violation)) {
      return { same: true, trace };
    }
    const detail = `${violation.kind} "${violation.name}": ${violation.message}`;
    return { same: false, trace, outcome: "other-violation", detail };
  }

  /** Adopts the plan if it still has the violation. */
  async #try(plan: Plan): Promise<boolean> {
    if (this.#stopped) return false;
    const text = JSON.stringify(plan);
    if (this.#rejected.has(text)) return false;
    const attempt = await this.#attempt(plan);
    if (attempt.same) this.#best = attempt.trace;
    else this.#rejected.add(text);
    return attempt.same;
  }

  async *#freeze(): AsyncGenerator<ShrinkStep, void, void> {
    if (this.#best.plan.jitter === "calm" || this.#stopped) return;
    const before = this.#best.plan.faults.length;
    const plan = freezeJitter(this.#scenario, this.#best);
    if (!(await this.#try(plan))) {
      throw new BadluckError(
        "divergence",
        "making random network behaviour explicit lost the violation. Either the scenario depends " +
          "on something outside its Env, or this is a bug in badluck.",
      );
    }
    const added = plan.faults.length - before;
    yield this.#step("freeze", `made random network behaviour explicit: ${count(added, "fault")}`);
  }

  async *#minimize(): AsyncGenerator<ShrinkStep, void, void> {
    // Cheap guesses first: what never happened cannot matter.
    const { plan, stats, violation } = this.#best;
    const unused = new Set(stats.unusedFaults);
    const late = new Set(plan.ops.filter((op) => op.at > violation!.t).map((op) => op.id));
    const idle = elementsOf(plan).filter(({ element, id }) =>
      element === "fault" ? unused.has(id) : late.has(id),
    );
    if (idle.length > 0 && (await this.#try(remove(plan, idle)))) {
      yield this.#step("minimize", `removed ${describe(idle)} without effect`);
    }

    // Then halves, quarters and so on, until no single part can go.
    let size = Math.ceil(elementsOf(this.#best.plan).length / 2);
    while (size > 0 && !this.#stopped) {
      let removedAny = false;
      for (let start = 0; start < elementsOf(this.#best.plan).length; ) {
        const chunk = elementsOf(this.#best.plan).slice(start, start + size);
        if (await this.#try(remove(this.#best.plan, chunk))) {
          removedAny = true;
          yield this.#step("minimize", `removed ${describe(chunk)}`);
        } else {
          start += size;
        }
      }
      if (size > 1) size = Math.ceil(size / 2);
      else if (!removedAny) size = 0;
    }
  }

  async *#simplify(): AsyncGenerator<ShrinkStep, void, void> {
    for (let progress = true; progress; ) {
      progress = false;
      for (const { element, id } of elementsOf(this.#best.plan)) {
        // Each success may open the way for more on the same part.
        for (let found = true; found; ) {
          found = false;
          for (const { plan, note } of simplerPlans(this.#best.plan, element, id)) {
            if (!(await this.#try(plan))) continue;
            yield this.#step("simplify", note);
            found = progress = true;
            break;
          }
        }
      }
    }
  }

  async #verify(): Promise<{
    removals: Removal[];
    unneeded: { id: string; trace: Trace } | null;
  }> {
    const removals: Removal[] = [];
    for (const part of elementsOf(this.#best.plan)) {
      if (this.#stopped) break;
      const plan = remove(this.#best.plan, [part]);
      const attempt = await this.#attempt(plan);
      if (attempt.same) return { removals: [], unneeded: { id: part.id, trace: attempt.trace } };
      // Perhaps the part was only there to be counted: without it, "the 4th copy" is the 3rd.
      const aimed = attempt.trace && aimAgain(this.#best, plan, attempt.trace);
      if (aimed && !this.#stopped) {
        const again = await this.#attempt(aimed);
        if (again.same) return { removals: [], unneeded: { id: part.id, trace: again.trace } };
      }
      removals.push({ ...part, outcome: attempt.outcome, detail: attempt.detail });
    }
    return { removals, unneeded: null };
  }
}

/** Two bugs that both throw an `Error` are not the same violation. */
function isSame(a: Violation, b: Violation): boolean {
  if (a.kind !== b.kind || a.name !== b.name) return false;
  const [here, there] = [thrownAt(a), thrownAt(b)];
  return here === null || there === null || here === there;
}

function elementsOf(plan: Plan): Element[] {
  return [
    ...plan.faults.map(({ id }): Element => ({ element: "fault", id })),
    ...plan.ops.map(({ id }): Element => ({ element: "op", id })),
  ];
}

function remove(plan: Plan, elements: readonly Element[]): Plan {
  const gone = (element: Element["element"]) =>
    new Set(elements.filter((e) => e.element === element).map((e) => e.id));
  const faults = gone("fault");
  const ops = gone("op");
  return {
    ...plan,
    faults: plan.faults.filter(({ id }) => !faults.has(id)),
    ops: plan.ops.filter(({ id }) => !ops.has(id)),
  };
}

/**
 * `plan` is that of `before` without some part, and `after` is its run. Messages are named by number,
 * so its message faults may now hit another message. Returns a plan in which they hit the ones that
 * were sent at the same time as before, or `null` if they already do.
 */
function aimAgain(before: Trace, plan: Plan, after: Trace): Plan | null {
  const sends = (trace: Trace, link: string) =>
    trace.events.flatMap((e) => (e.kind === "send" && linkOf(e.key) === link ? [e] : []));
  const faults = plan.faults.map((fault): Fault => {
    if (!("message" in fault)) return fault;
    const link = linkOf(fault.message);
    const old = sends(before, link);
    const hit = old.find(({ key }) => key === fault.message);
    if (hit === undefined) return fault;
    // Of several sent at that moment, the one with the same contents.
    const alike = (e: typeof hit) =>
      e.t === hit.t && JSON.stringify(e.msg) === JSON.stringify(hit.msg);
    const nth = old.filter(alike).indexOf(hit);
    const now = sends(after, link).filter(alike)[nth];
    return now === undefined ? fault : { ...fault, message: now.key };
  });
  const moved = JSON.stringify(faults) !== JSON.stringify(plan.faults);
  return moved ? { ...plan, faults } : null;
}

/** The name of a message without its number. */
const linkOf = (key: string) => key.slice(0, key.lastIndexOf("#"));

function count(n: number, what: string): string {
  return `${n} ${what}${n === 1 ? "" : "s"}`;
}

function describe(elements: readonly Element[]): string {
  if (elements.length <= 3) return elements.map(({ id }) => id).join(", ");
  const faults = elements.filter(({ element }) => element === "fault").length;
  const ops = elements.length - faults;
  return [faults > 0 && count(faults, "fault"), ops > 0 && count(ops, "operation")]
    .filter(Boolean)
    .join(" and ");
}

// ---------------------------------------------------------------------------------------------
// Freezing

/**
 * A `calm` plan that does what the trace's `seeded` plan did. Only message events tell the
 * difference, because they now name the fault that chance played before.
 */
export function freezeJitter(scenario: AnyScenario, trace: Trace): Plan {
  const { plan } = trace;
  const base = scenario.network?.base ?? 5;
  const faults = plan.faults.map((fault): Fault => ({ ...fault }));
  const ids = new Set(faults.map(({ id }) => id));
  const counters = { drop: 0, delay: 0, duplicate: 0 };
  const newId = (kind: keyof typeof counters) => {
    let id: string;
    do id = `${kind}${++counters[kind]}`;
    while (ids.has(id));
    ids.add(id);
    return id;
  };
  const delays = new Map<string, Extract<Fault, { kind: "delay" }>[]>();
  for (const fault of faults) {
    if (fault.kind !== "delay") continue;
    delays.set(fault.message, [...(delays.get(fault.message) ?? []), fault]);
  }

  for (const event of trace.events) {
    if (event.kind === "send" && event.latency !== null) {
      const explicit = delays.get(event.key) ?? [];
      // Delays that came too late to apply do not count.
      const applied = explicit.filter(({ id }) => event.faults.includes(id));
      const extra = exact(event.latency - base - applied.reduce((sum, { by }) => sum + by, 0));
      if (extra <= 0) continue;
      if (applied[0] !== undefined) applied[0].by = exact(applied[0].by + extra);
      else faults.push({ id: newId("delay"), kind: "delay", message: event.key, by: extra });
    } else if (event.kind === "drop" && event.reason === "loss") {
      faults.push({ id: newId("drop"), kind: "drop", message: event.key });
    } else if (event.kind === "duplicate" && event.fault === null) {
      const sent = trace.events[event.cause!] as Extract<TraceEvent, { kind: "send" }>;
      const by = exact(event.latency - sent.latency!);
      faults.push({ id: newId("duplicate"), kind: "duplicate", message: event.key, by });
    }
  }
  return { ...plan, jitter: "calm", faults };
}

/** To the microsecond, which is what the engine counts in. */
function exact(ms: number): number {
  return Math.round(ms * 1000) / 1000;
}

// ---------------------------------------------------------------------------------------------
// Simplifying

type Variant<T> = { value: T; note: string };

function* simplerPlans(
  plan: Plan,
  element: Element["element"],
  id: string,
): Generator<{ plan: Plan; note: string }> {
  if (element === "op") {
    const index = plan.ops.findIndex((op) => op.id === id);
    const op = plan.ops[index]!;
    for (const at of simplerNumbers(op.at)) {
      // Overtaking another operation would not be the same workload any more.
      const isFirst = (a: number, i: number, b: number) => a < b || (a === b && i < index);
      const keepsOrder = plan.ops.every(
        (other, i) => i === index || isFirst(other.at, i, op.at) === isFirst(other.at, i, at),
      );
      if (!keepsOrder) continue;
      const ops = plan.ops.map((other): Op => (other === op ? { ...op, at } : other));
      yield { plan: { ...plan, ops }, note: `${id} at ${at} ms instead of ${op.at}` };
    }
    return;
  }
  const fault = plan.faults.find((fault) => fault.id === id)!;
  for (const { value, note } of simplerFaults(fault)) {
    const faults = plan.faults.map((other) => (other === fault ? value : other));
    yield { plan: { ...plan, faults }, note: `${id}: ${note}` };
  }
}

/** Every variant is strictly simpler, so that taking one after the other comes to an end. */
function* simplerFaults(fault: Fault): Generator<Variant<Fault>> {
  function* numbers(field: string, now: number, simpler: Iterable<number>) {
    for (const next of simpler) {
      yield {
        value: { ...fault, [field]: next } as Fault,
        note: `${field} ${next} instead of ${now}`,
      };
    }
  }
  switch (fault.kind) {
    case "crash": {
      const weaker = {
        keep: [],
        "lose-unsynced": ["keep"],
        torn: ["keep", "lose-unsynced"],
      } as const;
      for (const disk of weaker[fault.disk]) {
        yield { value: { ...fault, disk }, note: `${disk} instead of ${fault.disk}` };
      }
      yield* numbers("at", fault.at, simplerNumbers(fault.at));
      if (fault.restartAfter !== null) {
        yield* numbers("restartAfter", fault.restartAfter, shorter(fault.restartAfter));
      }
      break;
    }
    case "pause":
      yield* numbers("at", fault.at, simplerNumbers(fault.at));
      yield* numbers("duration", fault.duration, shorter(fault.duration));
      break;
    case "partition":
      // Names in no group are not cut off from anyone, which is less of a disturbance.
      for (const [i, group] of (fault.groups ?? []).entries()) {
        for (const name of group.length > 1 ? group : []) {
          const groups = fault.groups!.map((g, j) => (i === j ? g.filter((n) => n !== name) : g));
          yield { value: { ...fault, groups }, note: `without ${name}` };
        }
      }
      for (const side of ["from", "to"] as const) {
        const names = fault.oneWay?.[side] ?? [];
        for (const name of names.length > 1 ? names : []) {
          const oneWay = { ...fault.oneWay!, [side]: names.filter((n) => n !== name) };
          yield { value: { ...fault, oneWay }, note: `without ${name}` };
        }
      }
      yield* numbers("at", fault.at, simplerNumbers(fault.at));
      yield* numbers("duration", fault.duration, shorter(fault.duration));
      break;
    case "clock": {
      if (fault.drift !== undefined) {
        const { drift: _, ...steady } = fault;
        yield { value: steady, note: "no drift" };
      }
      yield* numbers("at", fault.at, simplerNumbers(fault.at));
      const sign = Math.sign(fault.jump);
      for (const { value, note } of numbers("jump", fault.jump, shorter(Math.abs(fault.jump)))) {
        const jump = sign * (value as { jump: number }).jump || 0;
        yield { value: { ...value, jump } as Fault, note: sign < 0 ? `jump ${jump}` : note };
      }
      break;
    }
    case "delay":
      yield* numbers("by", fault.by, shorter(fault.by));
      break;
    case "duplicate":
      if (fault.by !== undefined) {
        const { by: _, ...plain } = fault;
        yield { value: plain, note: "after the usual latency" };
        yield* numbers("by", fault.by, shorter(fault.by));
      }
      break;
    case "drop":
      break;
  }
}

/** 0, then the nearest numbers with fewer digits, roughest first. For moments in time. */
export function* simplerNumbers(value: number): Generator<number> {
  if (value === 0) return;
  yield 0;
  yield* rounder(value);
}

/** Small round numbers below `value`, smallest first, then rounder ones near it. For durations. */
export function* shorter(value: number): Generator<number> {
  if (value === 0) return;
  yield 0;
  for (let power = 1; power < value; power *= 10) {
    for (const digit of [1, 2, 5]) {
      if (digit * power < value) yield digit * power;
    }
  }
  yield* rounder(value);
}

function* rounder(value: number): Generator<number> {
  const us = Math.round(value * 1000);
  for (let unit = 10 ** Math.floor(Math.log10(us)); unit >= 10; unit /= 10) {
    // Nothing between here and `value` is rounder than `value` is.
    if (us % unit === 0) return;
    yield (Math.floor(us / unit) * unit) / 1000;
    yield (Math.ceil(us / unit) * unit) / 1000;
  }
}
