import { describe, expect, test } from "vitest";
import {
  type AnyScenario,
  type Fault,
  models,
  type Plan,
  type Progress,
  run,
  type SearchOptions,
  search,
} from "../src/index.ts";
import { bugs, wal } from "./bugs.ts";
import { sim } from "./helpers.ts";
import { stress } from "./stress-scenario.ts";

async function collect(scenario: AnyScenario, options?: SearchOptions): Promise<Progress[]> {
  const all: Progress[] = [];
  for await (const progress of search(scenario, options)) all.push(progress);
  return all;
}
const plans = (progress: Progress[]) =>
  progress.flatMap((p) => (p.status === "searching" ? [p.plan] : []));

const strategies = ["guided", "random"] as const;

describe.each(strategies)("%s search", (strategy) => {
  test.each(bugs.map((bug) => [bug.name, bug] as const))("finds the bug in %s", async (_, bug) => {
    const progress = await collect(bug, { strategy, maxRuns: 500 });
    const last = progress.at(-1)!;
    if (last.status !== "found") throw new Error("not found");
    expect(last.trace.violation).not.toBe(null);
    expect((await run(bug, last.trace.plan)).hash).toBe(last.trace.hash);
    expect(progress.filter((p) => p.status !== "searching")).toEqual([last]);
  });

  test("is a function of its seed", async () => {
    const options = { strategy, maxRuns: 60 };
    const first = await collect(stress, { ...options, seed: 5 });
    expect(await collect(stress, { ...options, seed: 5 })).toEqual(first);
    expect(plans(await collect(stress, { ...options, seed: 6 }))).not.toEqual(plans(first));
  });

  test("stops at maxRuns and says what it did", async () => {
    const progress = await collect(stress, { strategy, maxRuns: 25 });
    expect(plans(progress)).toHaveLength(25);
    const last = progress.at(-1)!;
    expect(last).toMatchObject({ status: "exhausted", runs: 25, undecided: 0 });
    expect(last.events).toBeGreaterThan(25);
    expect(last.states).toBeGreaterThan(25);
    progress.slice(1).forEach((p, i) => {
      expect(p.runs).toBeGreaterThanOrEqual(progress[i]!.runs);
      expect(p.states).toBeGreaterThanOrEqual(progress[i]!.states);
    });
  });

  test("can be cancelled", async () => {
    const signal = { aborted: false };
    const seen: Progress[] = [];
    for await (const progress of search(stress, { strategy, signal, maxRuns: 100 })) {
      seen.push(progress);
      if (progress.runs === 7) signal.aborted = true;
    }
    expect(seen.at(-1)).toMatchObject({ status: "exhausted", runs: 7 });
  });

  test("tries every kind of fault and never exceeds the budget", async () => {
    const seen = new Set<string>();
    const window = [50, 300] as const;
    const scenario = { ...stress, faults: { ...stress.faults, window } };
    for (const plan of plans(await collect(scenario, { strategy, maxRuns: 400 }))) {
      checkBudget(scenario, plan);
      for (const { kind } of plan.faults) seen.add(kind);
    }
    expect([...seen].sort()).toEqual(
      ["clock", "crash", "delay", "drop", "duplicate", "partition", "pause"].sort(),
    );
  });

  test("message faults aim at messages that exist", async () => {
    let applied = 0;
    let all = 0;
    for (const plan of plans(await collect(stress, { strategy, maxRuns: 150 }))) {
      const { unusedFaults } = (await run(stress, plan)).stats;
      const targeted = plan.faults.filter((fault) => "message" in fault);
      all += targeted.length;
      applied += targeted.filter(({ id }) => !unusedFaults.includes(id)).length;
    }
    expect(all).toBeGreaterThan(50);
    // The messages are those of an earlier run, and nodes here choose at random whom to talk to.
    // Aiming at anything but real messages would give 0.
    expect(applied / all).toBeGreaterThan(0.3);
  });
});

/** The budget is a promise: "upper bounds on what may be thrown at the system". */
function checkBudget({ faults: budget }: AnyScenario, { faults }: Plan): void {
  const [from, to] = budget.window!;
  for (const kind of [
    "crash",
    "pause",
    "partition",
    "clock",
    "drop",
    "delay",
    "duplicate",
  ] as const) {
    const count = faults.filter((fault) => fault.kind === kind).length;
    expect(count, kind).toBeLessThanOrEqual(budget[kind]?.max ?? 0);
  }
  for (const fault of faults) {
    if ("at" in fault) {
      expect(fault.at).toBeGreaterThanOrEqual(from);
      expect(fault.at).toBeLessThanOrEqual(to);
    }
    const [low, high] = budget.delay!.by;
    if (fault.kind === "delay") expect(fault.by >= low && fault.by <= high).toBe(true);
  }
  expect(new Set(faults.map(({ id }: Fault) => id)).size).toBe(faults.length);
}

test("a scenario that remembers earlier runs is refused, not reported", async () => {
  let runs = 0;
  const scenario = sim({
    nodes: { n: (env) => env.observe(++runs) },
    invariants: { few: ({ nodes }) => Number(nodes.n!.state) < 5 || `run ${nodes.n!.state}` },
  });
  await expect(collect(scenario)).rejects.toMatchObject({ code: "divergence" });
});

test("an error of the scenario ends the search and names the plan", async () => {
  const scenario = {
    ...wal,
    invariants: {
      picky: ({ events }: { events: readonly { kind: string }[] }) => {
        if (events.some(({ kind }) => kind === "crash")) throw new Error("oops");
        return true as const;
      },
    },
  };
  const error = await collect(scenario).catch((e) => e);
  expect(error).toMatchObject({ code: "scenario-threw" });
  expect(error.plan.faults.map(({ kind }: Fault) => kind)).toContain("crash");
  await expect(run(scenario, error.plan)).rejects.toThrow("oops");
});

test("runs whose history the checker could not judge are counted", async () => {
  const scenario = sim({
    client: async (env, { input }) => (input.type === "read" ? ["never"] : env.sleep(1e6)),
    model: models.log(),
    workload: () => [
      ...Array.from({ length: 12 }, (_, value) => ({
        id: `a${value}`,
        client: "c",
        at: 0,
        input: { type: "append", value },
      })),
      { id: "r", client: "c", at: 0, input: { type: "read" } },
    ],
  });
  const last = (await collect(scenario, { maxRuns: 2 })).at(-1);
  expect(last).toMatchObject({ status: "exhausted", runs: 2, undecided: 2 });
});

test("refuses a limit that would end the search before it began, or never", async () => {
  for (const maxRuns of [Number.NaN, 0, -1, 1.5]) {
    await expect(collect(ladder, { maxRuns }), `${maxRuns}`).rejects.toThrow(/maxRuns/);
  }
});

/**
 * Three crashes in a row must each hit a window of 8 ms in every 50. Each hit shows in the state,
 * so that a search can get there one step at a time.
 */
const ladder = sim({
  nodes: {
    n: async (env) => {
      const armed = (await env.disk.read("armed")) === "yes";
      const rung = armed ? Number((await env.disk.read("rung")) ?? 0) + 1 : 0;
      env.observe({ rung });
      await env.disk.write("rung", String(rung));
      for (;;) {
        await env.sleep(50 - (env.now() % 50));
        await env.disk.write("armed", "yes");
        await env.sleep(8);
        await env.disk.write("armed", "no");
      }
    },
  },
  faults: { crash: { max: 3, restartAfter: [1, 5], disk: ["keep"] } },
  duration: 500,
  invariants: { low: ({ nodes }) => ((nodes.n!.state as { rung: number })?.rung ?? 0) < 3 || "up" },
});

test("guidance finds a bug behind several steps in fewer runs", { timeout: 60_000 }, async () => {
  const effort = { guided: 0, random: 0 };
  for (const strategy of strategies) {
    for (const seed of [1, 1001, 2001, 3001, 4001]) {
      effort[strategy] += (await collect(ladder, { strategy, seed, maxRuns: 1000 })).at(-1)!.runs;
    }
  }
  expect(effort.guided).toBeLessThan(effort.random / 2);
});
