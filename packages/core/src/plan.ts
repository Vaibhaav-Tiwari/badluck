import { BadluckError } from "./errors.ts";
import { enter, leave, refuseNesting } from "./guard.ts";
import { Random } from "./random.ts";
import type {
  AnyScenario,
  CrashDisk,
  Fault,
  FaultBudget,
  Gen,
  MessageKey,
  Op,
  Plan,
  Range,
} from "./types.ts";
import { validatePlan, validateScenario } from "./validate.ts";

export interface MakePlanOptions {
  /**
   * Messages that `drop`, `delay` and `duplicate` faults may target, usually the keys of `send`
   * events in an earlier trace. Without it the plan has no faults of these kinds, because which
   * messages exist is not known before running.
   */
  messages?: readonly MessageKey[];
}

/** Draws a random plan: the scenario's workload, plus faults within its budget. */
export function makePlan(scenario: AnyScenario, seed: number, options: MakePlanOptions = {}): Plan {
  refuseNesting("makePlan()");
  validateScenario(scenario);
  return validatePlan(scenario, {
    version: 1,
    seed,
    ops: makeOps(scenario, seed),
    faults: makeFaults(scenario, seed, options.messages ?? []),
    jitter: "seeded",
  });
}

function makeOps(scenario: AnyScenario, seed: number): Op[] {
  let failure: Error | null = null;
  const fatal = (error: BadluckError) => {
    failure ??= error;
    return error;
  };
  enter({
    escaped: (what, instead) =>
      fatal(
        new BadluckError(
          "escape",
          `the workload of "${scenario.name}" used ${what}, so the same seed would not give the ` +
            `same plan. Use the generator it is given${instead === "env.random()" ? ", such as gen.float()" : ""}.`,
        ),
      ),
    fatal,
  });
  try {
    const ops = scenario.workload(makeGen(new Random(seed, "workload"), scenario.duration));
    if (failure !== null) throw failure;
    return ops;
  } catch (error) {
    if (failure !== null) throw failure;
    throw new BadluckError("scenario-threw", `the workload of "${scenario.name}" threw: ${error}`, {
      cause: error,
    });
  } finally {
    leave();
  }
}

function makeGen(random: Random, duration: number): Gen {
  const gen: Gen = {
    int: (min, max) => random.int(min, max),
    float: () => random.next(),
    bool: (probability = 0.5) => random.next() < probability,
    pick: (items) => {
      if (items.length === 0) throw new RangeError("gen.pick() needs at least one item");
      return items[random.int(0, items.length - 1)]!;
    },
    ops: ({ count, clients, window = [0, Math.floor(duration / 2)], input }) =>
      Array.from({ length: count }, (_, index) => ({
        client: gen.pick(clients),
        at: random.int(window[0], window[1]),
        input: input(gen, index),
      }))
        .sort((a, b) => a.at - b.at)
        .map((op, index) => ({ id: `op${index + 1}`, ...op })),
  };
  return gen;
}

const CRASH_DISKS: readonly CrashDisk[] = ["keep", "lose-unsynced", "torn"];

function makeFaults(scenario: AnyScenario, seed: number, messages: readonly string[]): Fault[] {
  const budget: FaultBudget = scenario.faults;
  const nodes = Object.keys(scenario.nodes).sort();
  // Faults from `duration` on have no effect.
  const last = scenario.duration - 0.001;
  const [from, to] = budget.window ?? [0, last];
  const window: Range = [Math.min(from, last), Math.min(to, last)];
  const span: Range = [1, Math.max(1, scenario.duration / 4)];
  const faults: Fault[] = [];

  // Each kind has its own random stream, so changing one budget leaves the other kinds alone.
  const add = (
    kind: Fault["kind"],
    limit: { max: number } | undefined,
    make: (random: Random, id: string) => Fault,
  ) => {
    if (limit === undefined) return;
    const random = new Random(seed, `faults/${kind}`);
    const count = random.int(0, limit.max);
    for (let n = 1; n <= count; n++) faults.push(make(random, `${kind}${n}`));
  };

  if (nodes.length > 0) {
    add("crash", budget.crash, (random, id) => {
      const { restartAfter = span, disk = CRASH_DISKS } = budget.crash!;
      return {
        id,
        kind: "crash",
        node: pick(random, nodes),
        at: between(random, window),
        restartAfter: restartAfter === null ? null : between(random, restartAfter),
        disk: pick(random, disk),
      };
    });
    add("pause", budget.pause, (random, id) => ({
      id,
      kind: "pause",
      node: pick(random, nodes),
      at: between(random, window),
      duration: between(random, budget.pause?.duration ?? span),
    }));
    add("clock", budget.clock, (random, id) => {
      const { jump, drift } = budget.clock!;
      const fault = {
        id,
        kind: "clock" as const,
        node: pick(random, nodes),
        at: between(random, window),
        jump: between(random, jump),
      };
      return drift === undefined ? fault : { ...fault, drift: between(random, drift, 1e6) };
    });
  }
  if (nodes.length > 1) {
    add("partition", budget.partition, (random, id) => {
      const at = between(random, window);
      const duration = between(random, budget.partition?.duration ?? span);
      const [a, b] = split(random, nodes);
      const oneWay = budget.partition?.oneWay === true && random.next() < 0.5;
      return oneWay
        ? { id, kind: "partition", at, duration, oneWay: { from: a, to: b } }
        : { id, kind: "partition", at, duration, groups: [a, b] };
    });
  }
  if (messages.length > 0) {
    add("drop", budget.drop, (random, id) => ({
      id,
      kind: "drop",
      message: pick(random, messages),
    }));
    add("delay", budget.delay, (random, id) => ({
      id,
      kind: "delay",
      message: pick(random, messages),
      by: between(random, budget.delay!.by),
    }));
    add("duplicate", budget.duplicate, (random, id) => {
      const message = pick(random, messages);
      const by = budget.duplicate?.by;
      return by === undefined
        ? { id, kind: "duplicate", message }
        : { id, kind: "duplicate", message, by: between(random, by) };
    });
  }
  return faults;
}

function pick<T>(random: Random, items: readonly T[]): T {
  if (items.length === 0) throw new BadluckError("invalid-scenario", "empty list in fault budget");
  return items[random.int(0, items.length - 1)]!;
}

/** A number in the range, by default to the microsecond. */
function between(random: Random, [min, max]: Range, unit = 1000): number {
  return random.int(Math.ceil(min * unit), Math.floor(max * unit)) / unit;
}

/** Two non-empty halves of `nodes`, each sorted. */
function split(random: Random, nodes: readonly string[]): [string[], string[]] {
  const shuffled = [...nodes];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = random.int(0, i);
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  const cut = random.int(1, nodes.length - 1);
  return [shuffled.slice(0, cut).sort(), shuffled.slice(cut).sort()];
}
