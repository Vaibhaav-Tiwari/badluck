import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  type AnyScenario,
  type Json,
  makePlan,
  models,
  type Plan,
  replay,
  run,
  type ShrinkOptions,
  type ShrinkStep,
  shrink,
  type Trace,
} from "../src/index.ts";
import { bugs, double, lossy, reorder, stale, wal } from "./bugs.ts";
import { plan, sim } from "./helpers.ts";

/** A failing random run, starting the search at `seed`. */
async function failing(scenario: AnyScenario, seed = 0): Promise<Trace> {
  for (let i = seed; i < seed + 500; i++) {
    const trace = await run(scenario, makePlan(scenario, i));
    if (trace.violation !== null) return trace;
  }
  throw new Error(`${scenario.name} never failed`);
}

async function shrunk(scenario: AnyScenario, trace: Trace, options?: ShrinkOptions) {
  const steps: ShrinkStep[] = [];
  for await (const step of shrink(scenario, trace, options)) steps.push(step);
  return { steps, last: steps.at(-1)! };
}

const size = ({ faults, ops }: Plan) => faults.length + ops.length;
const without = (plan: Plan, id: string): Plan => ({
  ...plan,
  faults: plan.faults.filter((fault) => fault.id !== id),
  ops: plan.ops.filter((op) => op.id !== id),
});
/** The events, without which fault gets the blame for what happens to a message. */
const story = (trace: Trace) =>
  trace.events.map((event) => {
    const { faults: _, fault: __, reason: ___, ...rest } = event as Record<string, unknown>;
    return rest;
  });
/** As in a case file. */
const withoutStack = (trace: Trace): Trace => {
  const { stack: _, ...violation } = trace.violation!;
  return { ...trace, violation };
};
const identity = ({ violation }: Trace) => violation && [violation.kind, violation.name];

/** The primary confirms before the backup, which answers reads, has a copy. */
const lateCopy: AnyScenario = {
  name: "late copy",
  nodes: {
    primary: (env) =>
      env.onMessage((from, msg) => {
        env.send("backup", { type: "copy", value: (msg as { value: Json }).value });
        env.send(from, { type: "done" });
      }),
    backup: (env) => {
      let value: Json = null;
      env.onMessage((from, msg) => {
        const m = msg as { type: string; value: Json };
        if (m.type === "copy") value = m.value;
        else env.send(from, { type: "value", value });
      });
    },
  },
  client: async (env, { input }) => {
    if ((input as { type: string }).type === "read") {
      return ((await env.request("backup", { type: "get" })) as { value: Json }).value;
    }
    await env.request("primary", input);
    return null;
  },
  workload: () => [],
  faults: {},
  duration: 500,
  model: models.register(null),
};

describe("what is left", () => {
  test("no operation that only makes the number in the name of a message fit", async () => {
    // Without the first writes, the fault would hit another copy, or none. That says nothing about
    // whether they matter.
    const write = (id: string, at: number, value: number) => {
      return { id, client: "x", at, input: { type: "write", value } };
    };
    const trace = await run(
      lateCopy,
      plan({
        ops: [
          write("op1", 0, 1),
          write("op2", 0, 2),
          write("op3", 40, 3),
          { id: "op4", client: "y", at: 60, input: { type: "read" } },
        ],
        faults: [{ id: "late", kind: "delay", message: "primary>backup#copy#2", by: 20 }],
      }),
    );
    expect(trace.violation).toMatchObject({ kind: "linearizability" });
    const { last } = await shrunk(lateCopy, trace);
    expect(last.oneMinimal).toBe(true);
    expect(last.trace.plan.ops.map(({ id }) => id)).toEqual(["op3", "op4"]);
    expect(last.trace.plan.faults).toMatchObject([{ message: "primary>backup#copy#0" }]);
  });
  test("reordering: two operations and one delay, from random latency alone", async () => {
    const trace = await failing(reorder);
    expect(trace.plan.faults.filter((fault) => "message" in fault)).toEqual([]);
    const { last } = await shrunk(reorder, trace);
    expect(last.trace.plan.jitter).toBe("calm");
    expect(last.trace.plan.ops).toHaveLength(2);
    expect(last.trace.plan.faults).toHaveLength(1);
    expect(last.trace.plan.faults[0]!.kind).toBe("delay");
    expect(last).toMatchObject({ phase: "done", oneMinimal: true });
  });

  test("random duplication becomes a duplicate fault", async () => {
    const { last } = await shrunk(double, await failing(double));
    expect(last.trace.plan.ops).toHaveLength(1);
    expect(last.trace.plan.faults).toMatchObject([
      { kind: "duplicate", message: expect.stringMatching(/^alice\/op\d>counter#add#0$/) },
    ]);
  });

  test("random loss becomes a drop fault", async () => {
    for (let seed = 0; ; seed++) {
      const trace = await failing(lossy, seed);
      if (!trace.events.some((e) => e.kind === "drop" && e.reason === "loss")) continue;
      const { last } = await shrunk(lossy, trace);
      expect(last.trace.plan.ops).toHaveLength(1);
      expect(last.trace.plan.faults).toHaveLength(1);
      if (last.trace.plan.faults[0]!.kind === "drop") return;
    }
  });

  test("a crash gets a round time and the weakest disk mode that matters", async () => {
    const { last } = await shrunk(wal, await failing(wal));
    const { ops, faults } = last.trace.plan;
    expect(ops).toHaveLength(1);
    expect(ops[0]!.at).toBe(0);
    expect(faults).toMatchObject([{ kind: "crash", disk: "lose-unsynced" }]);
    const { at, restartAfter } = faults[0] as { at: number; restartAfter: number };
    expect(at % 10).toBe(0);
    expect(restartAfter).toBe(0);
  });

  test("a torn crash is weakened to one that loses everything", async () => {
    const torn = (seed: number) => {
      const random = makePlan(wal, seed);
      return {
        ...random,
        faults: [
          { id: "c", kind: "crash", node: "db", at: 150, restartAfter: 10, disk: "torn" } as const,
        ],
      };
    };
    let trace = await run(wal, torn(1));
    for (let seed = 2; trace.violation === null; seed++) trace = await run(wal, torn(seed));
    const { last } = await shrunk(wal, trace);
    expect(last.trace.plan.faults).toMatchObject([{ id: "c", disk: "lose-unsynced" }]);
  });

  test("a system that fails by itself needs no misfortune at all", async () => {
    const broken = sim({ invariants: { never: ({ t }) => t < 50 || "too late" } });
    const ops = [{ id: "op1", client: "c", at: 1, input: null }];
    const { last } = await shrunk(broken, await run(broken, plan({ ops })));
    expect(last.trace.plan).toMatchObject({ ops: [], faults: [] });
    expect(last).toMatchObject({ oneMinimal: true, removals: [] });
  });
});

test("an explicit delay and random latency on one message become one delay", async () => {
  const delayed = (seed: number): Plan => ({
    ...makePlan(reorder, seed),
    ops: [1, 2].map((n) => ({ id: `op${n}`, client: "alice", at: n, input: n })),
    faults: [{ id: "d", kind: "delay" as const, message: "from>to#step#0", by: 60 }],
  });
  // Which of the two goes first is up to the seed.
  let trace = await run(reorder, delayed(1));
  for (let seed = 2; trace.violation === null; seed++) trace = await run(reorder, delayed(seed));
  const { steps } = await shrunk(reorder, trace);
  const frozen = steps.find((step) => step.phase === "freeze")!.trace;
  const own = frozen.plan.faults.filter((f) => "message" in f && f.message === "from>to#step#0");
  expect(own).toMatchObject([{ id: "d", kind: "delay" }]);
  expect((own[0] as { by: number }).by).toBeGreaterThan(60);
  expect(story(frozen)).toEqual(story(trace));
});

test("freezing changes nothing but what message events blame", async () => {
  for (const scenario of bugs) {
    for (let seed = 0; seed < 5; seed++) {
      const trace = await failing(scenario, seed * 50);
      const { value } = await shrink(scenario, trace)[Symbol.asyncIterator]().next();
      const step = value as ShrinkStep;
      expect(step.phase).toBe("freeze");
      expect(step.trace.plan.jitter).toBe("calm");
      expect(story(step.trace)).toEqual(story(trace));
    }
  }
});

test("the violation stays the same one, even if a smaller plan has another", async () => {
  // Without the crash there is a different violation, which needs less.
  const scenario = sim({
    nodes: {
      n: (env) => {
        if (env.incarnation === 0) env.setTimer(20, () => env.observe("alone"));
        else env.observe("restarted");
      },
    },
    invariants: {
      "no restart": ({ nodes }) => nodes.n!.state !== "restarted" || "restarted",
      "never alone": ({ nodes }) => nodes.n!.state !== "alone" || "alone",
    },
  });
  const crash = {
    id: "c",
    kind: "crash",
    node: "n",
    at: 10,
    restartAfter: 3,
    disk: "keep",
  } as const;
  const { last } = await shrunk(scenario, await run(scenario, plan({ faults: [crash] })));
  expect(identity(last.trace)).toEqual(["invariant", "no restart"]);
  expect(last.removals).toEqual([
    {
      element: "fault",
      id: "c",
      outcome: "other-violation",
      detail: 'invariant "never alone": alone',
    },
  ]);
  expect(last.oneMinimal).toBe(true);
});

test("an error thrown elsewhere is another violation, even if its name is the same", async () => {
  const scenario = sim({
    nodes: {
      n: (env) =>
        env.onMessage((_, { type }) => {
          if (type === "one") throw new Error("the first bug");
          if (type === "two") throw new Error("the second bug");
        }),
    },
    client: async (env, { input }) => env.send("n", { type: input }),
  });
  const op = (n: number, input: string) => ({ id: `op${n}`, client: "c", at: 0, input });
  const ops = [op(1, "one"), op(2, "two"), op(3, "two")];
  const original = await run(scenario, plan({ ops }));
  expect(original.violation!.message).toContain("the first bug");
  for (const trace of [original, JSON.parse(JSON.stringify(original)), withoutStack(original)]) {
    const { last } = await shrunk(scenario, trace);
    expect(last.trace.violation!.message).toContain("the first bug");
    expect(last.trace.plan.ops.map(({ id }) => id)).toEqual(["op1"]);
    expect(last.oneMinimal).toBe(true);
  }
});

test("a removal whose outcome is not known does not count as needed", async () => {
  // Removing the operation makes the scenario itself blow up, which says nothing about the system.
  const scenario = sim({
    invariants: {
      bad: ({ t, history }) => {
        if (t >= 50 && history.length === 0) throw new Error("cannot judge");
        return t < 50 || "bad";
      },
    },
  });
  const ops = [{ id: "op1", client: "c", at: 0, input: null }];
  const { last } = await shrunk(scenario, await run(scenario, plan({ ops })));
  expect(last.trace.plan.ops).toHaveLength(1);
  expect(last.removals).toMatchObject([{ element: "op", id: "op1", outcome: "error" }]);
  expect(last.oneMinimal).toBe(false);
});

test("neither does one after which the checker gives up", { timeout: 60_000 }, async () => {
  // Ten unfinished appends and an impossible read are too much for the checker, and so are nine.
  // With all eleven operations another check fails first, so that no part can be left out.
  const scenario = sim({
    client: async (env, { input }) => (input.type === "read" ? ["never"] : env.sleep(1e6)),
    model: models.log(),
    eventually: { few: ({ history }) => history.length < 11 || "too many" },
  });
  const inputs = [...Array(10).keys()].map((value): Json => ({ type: "append", value }));
  const ops = [...inputs, { type: "read" }].map((input, i) => ({
    id: `op${i}`,
    client: "c",
    at: 0,
    input,
  }));
  const { last } = await shrunk(scenario, await run(scenario, plan({ ops })));
  expect(last.removals.map(({ outcome }) => outcome)).toEqual([
    ...inputs.map(() => "undecided"),
    "passed",
  ]);
  expect(last.oneMinimal).toBe(false);
});

describe("limits", () => {
  test("out of runs: the best so far, not claimed to be minimal", async () => {
    const trace = await failing(stale);
    const { last } = await shrunk(stale, trace, { maxRuns: 6 });
    expect(last).toMatchObject({ phase: "done", oneMinimal: false });
    expect(last.runs).toBeLessThanOrEqual(6);
    expect(identity(last.trace)).toEqual(identity(trace));
  });

  test("cancelled: likewise", async () => {
    const signal = { aborted: false };
    let last: ShrinkStep | undefined;
    for await (last of shrink(stale, await failing(stale), { signal })) signal.aborted = true;
    expect(last).toMatchObject({ phase: "done", oneMinimal: false });
  });

  test("a trace without a violation is refused", async () => {
    const trace = await run(sim({}), plan());
    await expect(shrunk(sim({}), trace)).rejects.toThrow(/no violation/);
  });

  test("a trace that does not replay is refused", async () => {
    const trace = await failing(wal);
    await expect(shrunk(wal, { ...trace, hash: "different" })).rejects.toMatchObject({
      code: "divergence",
    });
  });
});

test("operations keep their order", async () => {
  // Moving op2 to the start would "simplify" it, and make the numbers arrive in the wrong order.
  const { last } = await shrunk(reorder, await failing(reorder));
  const { ops } = last.trace.plan;
  expect(ops.map(({ input }) => input)).toEqual([...ops.map(({ input }) => input)].sort());
  expect(ops[0]!.at).toBeLessThanOrEqual(ops[1]!.at);
});

test("the same trace shrinks to the same plan", async () => {
  const trace = await failing(stale);
  const first = await shrunk(stale, trace);
  const second = await shrunk(stale, trace);
  expect(second.steps.map((s) => [s.note, s.trace.hash])).toEqual(
    first.steps.map((s) => [s.note, s.trace.hash]),
  );
});

test("property: shrunk plans fail alike, are no larger, and every part is needed", {
  timeout: 60_000,
}, async () => {
  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...bugs), fc.nat(1e6), async (scenario, seed) => {
      const original = await failing(scenario, seed);
      const { steps, last } = await shrunk(scenario, original);
      let previous = Number.POSITIVE_INFINITY;
      for (const { trace } of steps) {
        expect(identity(trace)).toEqual(identity(original));
        expect(size(trace.plan)).toBeLessThanOrEqual(previous);
        previous = size(trace.plan);
      }
      const { plan } = last.trace;
      await replay(scenario, last.trace);
      expect(last.trace.stats.unusedFaults).toEqual([]);

      // Check the claim without trusting `removals`.
      expect(last.oneMinimal).toBe(true);
      const parts = [...plan.faults, ...plan.ops].map(({ id }) => id);
      expect(last.removals.map(({ id }) => id)).toEqual(parts);
      for (const id of parts) {
        const rest = await run(scenario, without(plan, id));
        expect(identity(rest), `without ${id}`).not.toEqual(identity(original));
      }
    }),
    { numRuns: 60 },
  );
});
