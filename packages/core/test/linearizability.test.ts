import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  checkLinearizability,
  type HistoryEntry,
  type Json,
  type LinearizabilityResult,
  models,
  run,
  type SequentialModel,
} from "../src/index.ts";
import { plan, sim } from "./helpers.ts";
import { fits, isLinearizable, references, until } from "./linearizability-oracle.ts";

let count = 0;
/** `op(0, 10, input, output)` finished; `op(0, null, input)` did not. */
function op(start: number, end: number | null, input: Json, output: Json = null): HistoryEntry {
  const base = { op: `op${++count}`, client: "alice", input, start };
  return end === null
    ? { ...base, status: "unknown", end, reason: "request timed out" }
    : { ...base, status: "ok", end, output };
}
const read = { type: "read" };
const write = (value: Json) => ({ type: "write", value });
const register = models.register();

/** Six models with inputs that collide often. */
const value = fc.integer({ min: 1, max: 3 });
const owner = fc.constantFrom("a", "b");
const key = fc.constantFrom("x", "y");
const maybe = fc.option(value);
const type = <T extends string>(name: T) => fc.constant(name);
const cases: Record<string, { model: SequentialModel<never, never, never>; input: unknown }> = {
  register: {
    model: models.register() as never,
    input: fc.oneof(fc.constant(read), fc.record({ type: type("write"), value })),
  },
  casRegister: {
    model: models.casRegister() as never,
    input: fc.oneof(
      fc.constant(read),
      fc.record({ type: type("write"), value }),
      fc.record({ type: type("cas"), from: maybe, to: value }),
    ),
  },
  kv: {
    model: models.kv() as never,
    input: fc.oneof(
      fc.record({ type: type("get"), key }),
      fc.record({ type: type("put"), key, value }),
      fc.record({ type: type("delete"), key }),
      fc.record({ type: type("cas"), key, from: maybe, to: value }),
    ),
  },
  log: {
    model: models.log() as never,
    input: fc.oneof(fc.constant(read), fc.record({ type: type("append"), value })),
  },
  mutex: {
    model: models.mutex() as never,
    input: fc.record({ type: fc.constantFrom("acquire", "release"), owner }),
  },
  queue: {
    model: models.queue() as never,
    input: fc.oneof(
      fc.record({ type: type("dequeue") }),
      fc.record({ type: type("enqueue"), value }),
    ),
  },
};

/**
 * Histories of a real object: each operation takes effect at some moment while it runs, and an
 * unfinished one at any later moment or never. Some outputs are then replaced by those of others.
 */
function histories(name: string): fc.Arbitrary<HistoryEntry[]> {
  const entry = fc.record({
    input: cases[name]!.input as fc.Arbitrary<Json>,
    start: fc.nat(20),
    before: fc.nat(3),
    after: fc.nat(3),
    fate: fc.constantFrom("ok", "ok", "ok", "lost", "late"),
    corruptWith: fc.option(fc.nat(5), { freq: 4 }),
  });
  return fc.array(entry, { minLength: 1, maxLength: 6, size: "max" }).map((specs) => {
    const perform = references[name]!.create();
    const outputs = new Map<number, Json>();
    const point = (i: number) => specs[i]!.start + specs[i]!.before;
    const order = specs.map((_, i) => i).filter((i) => specs[i]!.fate !== "lost");
    for (const i of order.sort((a, b) => point(a) - point(b))) {
      outputs.set(i, perform(specs[i]!.input));
    }
    return specs.map((spec, i): HistoryEntry => {
      const base = { op: `op${i}`, client: `c${i}`, input: spec.input, start: spec.start };
      if (spec.fate !== "ok") return { ...base, status: "unknown", end: null, reason: "timeout" };
      const right = outputs.get(i)!;
      const wrong = plausible(right, spec.input, [...outputs.values()]);
      const output = spec.corruptWith === null ? right : wrong[spec.corruptWith % wrong.length]!;
      return { ...base, status: "ok", end: point(i) + spec.after, output };
    });
  });
}

/** Answers that this kind of operation could give. Some are right in other histories. */
function plausible(right: Json, input: Json, others: Json[]): Json[] {
  const { type } = input as { type: string };
  if (type === "write" || type === "put" || type === "delete" || type === "enqueue") return [null];
  if (typeof right === "boolean") return [false, true];
  if (Array.isArray(right)) return others.filter((other) => Array.isArray(other));
  return type === "append" ? [0, 1, 2] : [null, 1, 2, 3];
}

const check = (name: string, history: readonly HistoryEntry[]): LinearizabilityResult =>
  checkLinearizability(cases[name]!.model, history);

describe("a register", () => {
  test.each([
    ["nothing happened", [], "ok"],
    ["reads the initial value", [op(0, 1, read, null)], "ok"],
    ["reads what was written", [op(0, 1, write(1)), op(2, 3, read, 1)], "ok"],
    ["reads a stale value", [op(0, 1, write(1)), op(2, 3, read, null)], "violation"],
    ["a concurrent read may see either", [op(0, 9, write(1)), op(1, 2, read, null)], "ok"],
    ["touching intervals overlap", [op(0, 5, write(1)), op(5, 6, read, null)], "ok"],
    [
      "the value may not go back",
      [op(0, 9, write(1)), op(1, 2, read, 1), op(3, 4, read, null)],
      "violation",
    ],
    ["a lost write may take effect", [op(0, null, write(1)), op(5, 6, read, 1)], "ok"],
    ["a lost write may never do so", [op(0, null, write(1)), op(5, 6, read, null)], "ok"],
    [
      "a lost write may take effect late",
      [op(0, null, write(1)), op(5, 6, read, null), op(7, 8, read, 1)],
      "ok",
    ],
    [
      "a lost write takes effect only once",
      [op(0, null, write(1)), op(1, 2, write(2)), op(3, 4, read, 1), op(5, 6, read, 2)],
      "violation",
    ],
    [
      "a write cannot take effect before it starts",
      [op(0, 1, read, 1), op(2, null, write(1))],
      "violation",
    ],
  ] as [string, HistoryEntry[], string][])("%s", (_name, history, result) => {
    expect(checkLinearizability(register, history).result).toBe(result);
    expect(isLinearizable(references.register!, history)).toBe(result === "ok");
  });

  test("compares structured values regardless of property order", () => {
    const history = [op(0, 1, write({ a: 1, b: [2] })), op(2, 3, read, { b: [2], a: 1 })];
    expect(checkLinearizability(register, history).result).toBe("ok");
  });

  test("the initial value can be chosen", () => {
    const history = [op(0, 1, read, 7)];
    expect(checkLinearizability(models.register(7), history).result).toBe("ok");
    expect(checkLinearizability(register, history).result).toBe("violation");
  });
});

describe.each(Object.keys(cases))("%s agrees with brute force", (name) => {
  const reference = references[name]!;

  test("on the verdict, the witness and the operation that does not fit", {
    timeout: 60_000,
  }, async () => {
    const seen = { ok: 0, violation: 0, unknown: 0 };
    await fc.assert(
      fc.property(histories(name), (history) => {
        const result = check(name, history);
        seen[result.result]++;
        expect(result.result).toBe(isLinearizable(reference, history) ? "ok" : "violation");
        const byId = (id: string) => history.find((entry) => entry.op === id)!;

        if (result.result === "ok") {
          const placed = result.orders.flatMap(({ order }) => order.map((step) => step.op));
          expect(new Set(placed).size).toBe(placed.length);
          for (const { op, status } of history) if (status === "ok") expect(placed).toContain(op);
          for (const { order } of result.orders) {
            expect(
              fits(
                reference,
                order.map((step) => byId(step.op)),
              ),
            ).toBe(true);
          }
        }
        if (result.result === "violation") {
          const relevant = history.filter(
            (entry) => result.key === null || (entry.input as { key: string }).key === result.key,
          );
          const stuck = byId(result.stuck);
          if (stuck.status !== "ok") throw new Error("only a response can be impossible");
          expect(isLinearizable(reference, until(relevant, stuck.end))).toBe(false);
          // Everything before this response can still be explained, and `prefix` does it.
          const before = relevant.map((entry) =>
            entry.status === "ok" && entry.end >= stuck.end
              ? op(entry.start, null, entry.input)
              : entry,
          );
          relevant.forEach((entry, i) => {
            before[i] = { ...before[i]!, op: entry.op };
          });
          const order = result.prefix.map((step) => before.find((entry) => entry.op === step.op)!);
          for (const entry of before) if (entry.status === "ok") expect(order).toContain(entry);
          expect(fits(reference, order)).toBe(true);
        }
      }),
      { numRuns: 3000, seed: 1 },
    );
    // Both verdicts must be common, or the comparison says little.
    expect(seen.unknown).toBe(0);
    expect(seen.ok).toBeGreaterThan(300);
    expect(seen.violation).toBeGreaterThan(150);
  });
});

describe("a violation", () => {
  test("names the operation that cannot be placed and what came before", () => {
    const history = [
      op(0, 1, write(1)),
      op(2, 3, write(2)),
      op(4, 5, read, 1),
      op(6, 7, read, "irrelevant"),
    ];
    const [first, second, stale] = history.map((entry) => entry.op);
    expect(checkLinearizability(register, history)).toEqual({
      result: "violation",
      key: null,
      stuck: stale,
      prefix: [
        { op: first, state: 1 },
        { op: second, state: 2 },
      ],
      message:
        `no order of the operations explains why alice's ${stale} {"type":"read"} returned 1; ` +
        `the ones before it fit as ${first}, ${second}, leaving the state 2`,
    });
  });

  test("is reported for the key where it became impossible first", () => {
    const get = (k: string) => ({ type: "get", key: k });
    const history = [op(0, 1, get("a")), op(8, 9, get("a"), 1), op(2, 3, get("b"), 1)];
    expect(checkLinearizability(models.kv(), history)).toMatchObject({
      result: "violation",
      key: "b",
      stuck: history[2]!.op,
    });
  });
});

describe("effort", () => {
  /** Unfinished writes of different values, and a read of something never written. */
  const hard = (n: number) => [
    ...Array.from({ length: n }, (_, i) => op(0, null, { type: "append", value: i })),
    op(1, 2, read, ["never"]),
  ];

  test("an exhausted budget is unknown, never ok", () => {
    expect(checkLinearizability(models.log(), hard(12), { budget: 1000 })).toEqual({
      result: "unknown",
    });
    expect(checkLinearizability(models.log(), hard(3), { budget: 1000 }).result).toBe("violation");
  });

  test("a violation on one key counts even if another key is undecided", () => {
    const base = models.log();
    const keyed: typeof base = {
      ...base,
      step: (state, input, outcome) => base.step(state, input, outcome),
      key: (input) => (input as { key?: string }).key ?? "hard",
    };
    const wrong = op(0, 1, { type: "read", key: "easy" }, ["never"]);
    expect(checkLinearizability(keyed, [...hard(12), wrong], { budget: 1000 })).toMatchObject({
      result: "violation",
      key: "easy",
    });
  });

  test("memoisation keeps many concurrent operations with few states cheap", () => {
    // 2^20 subsets of 20 concurrent writes, but nothing here needs more than a few of them.
    const writes = Array.from({ length: 20 }, (_, i) => op(0, 100, write(i % 2)));
    const history = [...writes, op(101, 102, read, 1)];
    expect(checkLinearizability(register, history, { budget: 5000 }).result).toBe("ok");
  });

  test("a history of 5000 operations is no problem", () => {
    const history = Array.from({ length: 5000 }, (_, i) =>
      i % 2 === 0 ? op(i, i + 1.5, write(i)) : op(i + 0.6, i + 0.9, read, i - 1),
    );
    expect(checkLinearizability(register, history).result).toBe("ok");
  });
});

describe("mistakes in models are reported", () => {
  const model = (parts: Partial<SequentialModel<unknown, Json, Json>>) => ({
    initial: () => [],
    step: (state: unknown) => ({ state }),
    ...parts,
  });
  const history = [op(0, 1, 1), op(2, 3, 2)];

  test.each([
    [
      "modifying the state in place",
      model({
        step: (state) => {
          (state as number[]).push(1);
          return { state };
        },
      }),
      /the model threw.*must not be modified/s,
    ],
    ["an initial state that is not JSON", model({ initial: () => new Map() }), /is a Map/],
    ["a later state that is not JSON", model({ step: () => ({ state: new Set() }) }), /is a Set/],
    [
      "throwing",
      model({
        step: () => {
          throw new Error("oops");
        },
      }),
      /the model threw.*oops/s,
    ],
    ["unknown operations", models.kv(), /kv.*does not know/],
  ] as [string, SequentialModel<never, never, never>, RegExp][])("%s", (_name, broken, message) => {
    expect(() => checkLinearizability(broken, history)).toThrow(message);
  });
});

describe("in a run", () => {
  // A cache node that answers reads from its own memory: stale after a write to the other node.
  const scenario = sim({
    nodes: Object.fromEntries(
      ["a", "b"].map((id) => [
        id,
        (env) => {
          let value: Json = null;
          env.onMessage((from, msg) => {
            if ((msg as { type: string }).type === "write") value = (msg as { value: Json }).value;
            env.send(from, value);
          });
        },
      ]),
    ),
    client: (env, { input }) => env.request(input.node, input),
    model: models.register(),
  });
  const ops = (node: string) => [
    { id: "w", client: "alice", at: 0, input: { type: "write", value: 1, node: "a" } },
    { id: "r", client: "bob", at: 20, input: { type: "read", node } },
  ];

  test("a violation carries what the debugger needs", async () => {
    const { violation, stats } = await run(scenario, plan({ ops: ops("b") }));
    expect(violation).toMatchObject({
      kind: "linearizability",
      name: "linearizable",
      linearization: { key: null, stuck: "r", prefix: [{ op: "w", state: 1 }] },
    });
    expect(stats.linearizability).toBe("violation");
    const good = await run(scenario, plan({ ops: ops("a") }));
    expect(good.violation).toBe(null);
    expect(good.stats.linearizability).toBe("ok");
  });

  test("an undecided history is visible and not a violation", async () => {
    const pending = Array.from({ length: 24 }, (_, i) => ({
      id: `w${i}`,
      client: "alice",
      at: 0,
      input: { type: "append", value: i },
    }));
    const trace = await run(
      sim({
        client: async (env, { input }) => (input.type === "read" ? ["never"] : env.sleep(1e6)),
        model: models.log(),
      }),
      plan({ ops: [...pending, { id: "r", client: "bob", at: 1, input: read }] }),
    );
    expect(trace.violation).toBe(null);
    expect(trace.stats.linearizability).toBe("unknown");
  });

  test("a model that uses real randomness is caught", async () => {
    const model = {
      initial: () => null,
      step: () => {
        try {
          Math.random();
        } catch {}
        return { state: null };
      },
    };
    await expect(run({ ...scenario, model }, plan({ ops: ops("a") }))).rejects.toMatchObject({
      code: "escape",
    });
  });
});
