import { describe, expect, test } from "vitest";
import { type AnyScenario, type Fault, makePlan, replay, run } from "../src/index.ts";
import { plan, sim } from "./helpers.ts";

const scenario: AnyScenario = sim({
  nodes: { a: () => {}, b: () => {}, c: () => {} },
  duration: 1000,
  workload: (gen) =>
    gen.ops({ count: 5, clients: ["x", "y"], input: (g) => ({ value: g.int(1, 9) }) }),
  faults: {
    window: [100, 800],
    crash: { max: 2, restartAfter: [10, 20], disk: ["torn"] },
    pause: { max: 1, duration: [5, 6] },
    partition: { max: 2, oneWay: true },
    clock: { max: 1, jump: [-50, 50], drift: [0, 0.1] },
    drop: { max: 2 },
    delay: { max: 2, by: [1, 100] },
    duplicate: { max: 2 },
  },
});

describe("makePlan", () => {
  const plans = Array.from({ length: 300 }, (_, seed) => makePlan(scenario, seed));

  test("is a function of the seed and produces plain JSON", () => {
    expect(makePlan(scenario, 7)).toEqual(plans[7]);
    expect(plans[7]).not.toEqual(plans[8]);
    expect(JSON.parse(JSON.stringify(plans[7]))).toEqual(plans[7]);
  });

  test("stays within the budget and reaches all of it", () => {
    const most: Record<string, number> = {};
    for (const { faults } of plans) {
      const counts: Record<string, number> = {};
      for (const fault of faults) counts[fault.kind] = (counts[fault.kind] ?? 0) + 1;
      for (const [kind, n] of Object.entries(counts)) most[kind] = Math.max(most[kind] ?? 0, n);
    }
    expect(most).toEqual({ crash: 2, pause: 1, partition: 2, clock: 1 });
    const faults = plans.flatMap((p) => p.faults);
    for (const fault of faults) {
      if ("at" in fault) {
        expect(fault.at).toBeGreaterThanOrEqual(100);
        expect(fault.at).toBeLessThanOrEqual(800);
      }
      if (fault.kind === "crash") {
        expect(fault.disk).toBe("torn");
        expect(fault.restartAfter).toBeGreaterThanOrEqual(10);
        expect(fault.restartAfter).toBeLessThanOrEqual(20);
      }
      if (fault.kind === "partition" && fault.groups) {
        expect(fault.groups.flat().sort()).toEqual(["a", "b", "c"]);
        expect(fault.groups.every((group) => group.length > 0)).toBe(true);
      }
    }
    expect(faults.some((f) => f.kind === "partition" && f.oneWay)).toBe(true);
  });

  test("ops are sorted, uniquely named and within the first half", () => {
    for (const { ops } of plans) {
      expect(new Set(ops.map((o) => o.id)).size).toBe(5);
      expect(ops.map((o) => o.at)).toEqual(ops.map((o) => o.at).sort((a, b) => a - b));
      expect(ops.every((o) => o.at >= 0 && o.at <= 500)).toBe(true);
    }
  });

  test("uses message faults only when told which messages exist", () => {
    const messages = ["a>b#x#0", "a>b#x#1"];
    const faults = Array.from(
      { length: 100 },
      (_, seed) => makePlan(scenario, seed, { messages }).faults,
    ).flat();
    const kinds = new Set(faults.map((f) => f.kind));
    for (const kind of ["drop", "delay", "duplicate"] as const) expect(kinds).toContain(kind);
    for (const fault of faults) if ("message" in fault) expect(messages).toContain(fault.message);
  });

  test("giving message keys, or changing the workload, leaves the other faults alone", () => {
    const timed = (faults: Fault[]) => faults.filter((f) => !("message" in f));
    const messages = ["a>b#x#0"];
    const otherWork = { ...scenario, workload: () => [] };
    for (let seed = 0; seed < 50; seed++) {
      expect(timed(makePlan(scenario, seed, { messages }).faults)).toEqual(plans[seed]?.faults);
      expect(makePlan(otherWork, seed).faults).toEqual(plans[seed]?.faults);
    }
  });

  test("runs, and a workload that escapes is reported", async () => {
    for (const p of plans.slice(0, 20)) await run(scenario, p);
    const escaping = { ...scenario, workload: () => [Math.random()] } as unknown as AnyScenario;
    expect(() => makePlan(escaping, 1)).toThrow(/Math\.random/);
    expect(Math.random()).toBeLessThan(1);
  });
});

describe("replay", () => {
  test("returns an identical trace, also after a trip through JSON", async () => {
    const trace = await run(scenario, makePlan(scenario, 3));
    const saved = JSON.parse(JSON.stringify(trace));
    expect(await replay(scenario, saved)).toEqual(trace);
  });

  test.each([
    ["NaN", Number.NaN, "is NaN"],
    ["Infinity", Number.POSITIVE_INFINITY, "is Infinity"],
    ["a bigint", 1n, "is a bigint"],
  ])("a run that ends because a node shows %s replays too", async (_name, x, message) => {
    const broken = sim({ nodes: { a: (env) => env.observe({ x }) } });
    const trace = await run(broken, plan());
    expect(trace.violation).toMatchObject({
      kind: "exception",
      message: expect.stringContaining(`observed state.x ${message}`),
    });
    const saved = JSON.parse(JSON.stringify(trace));
    expect(saved).toEqual(trace);
    expect(await replay(broken, saved)).toEqual(trace);
  });

  test("points at the first event that differs", async () => {
    let calls = 0; // state that survives from one run to the next: exactly what users get wrong
    const leaky = sim({
      nodes: {
        a: async (env) => {
          env.log("same");
          await env.sleep(1);
          env.log(`call ${calls++}`);
        },
      },
    });
    const trace = await run(leaky, plan());
    const error = await replay(leaky, trace).catch((e) => e);
    expect(error).toMatchObject({ code: "divergence" });
    const index = trace.events.findIndex((e) => e.kind === "log" && e.text === "call 0");
    expect(error.message).toContain(`event ${index}`);
    expect(error.message).toContain("call 0");
    expect(error.message).toContain("call 1");
  });
});

test("unused faults are listed", async () => {
  const trace = await run(
    sim({ nodes: { a: () => {} } }),
    plan({
      faults: [
        { id: "used", kind: "crash", node: "a", at: 1, restartAfter: null, disk: "keep" },
        { id: "already-down", kind: "pause", node: "a", at: 2, duration: 1 },
        { id: "no-such-message", kind: "drop", message: "a>a#x#0" },
        { id: "too-late", kind: "clock", node: "a", at: 100, jump: 1 },
      ],
    }),
  );
  expect(trace.stats.unusedFaults).toEqual(["already-down", "no-such-message", "too-late"]);
});
