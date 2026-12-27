import { expect, test } from "vitest";
import { run } from "../src/index.ts";
import { type AnyEnv, events, logs, plan, sim } from "./helpers.ts";

test("nodes boot in sorted order; timers fire in time order, ties in the order they were set", async () => {
  const boot = async (env: AnyEnv) => {
    env.log(`boot ${env.nodes.join()}`);
    env.setTimer(20, () => env.log("late"));
    env.setTimer(10, () => env.log("first"));
    env.setTimer(10, () => env.log("second"));
    await env.sleep(15);
    env.log("slept");
  };
  const trace = await run(sim({ nodes: { b: boot, a: boot } }), plan());
  expect(logs(trace)).toEqual([
    [0, "a", "boot a,b"],
    [0, "b", "boot a,b"],
    [10, "a", "first"],
    [10, "a", "second"],
    [10, "b", "first"],
    [10, "b", "second"],
    [15, "a", "slept"],
    [15, "b", "slept"],
    [20, "a", "late"],
    [20, "b", "late"],
  ]);
  expect(trace.stats.time).toBe(100);
  expect(trace.violation).toBe(null);
});

test("a cancelled timer never fires", async () => {
  const trace = await run(
    sim({
      nodes: {
        a: (env) => {
          const timer = env.setTimer(10, () => env.log("fired"));
          env.setTimer(5, () => timer.cancel());
        },
      },
    }),
    plan(),
  );
  expect(logs(trace)).toEqual([]);
});

test("one event at a time: microtasks finish before the next event", async () => {
  let inside = 0;
  const busy = async (env: AnyEnv) => {
    expect(inside++).toBe(0);
    for (let i = 0; i < 100; i++) await Promise.resolve();
    inside--;
    env.log("done");
  };
  const trace = await run(sim({ nodes: { a: busy, b: busy, c: busy } }), plan());
  expect(trace.violation).toBe(null);
  expect(logs(trace)).toHaveLength(3);
});

test("a clock jump moves now() but not monotonic() or running timers", async () => {
  const trace = await run(
    sim({
      nodes: {
        a: async (env) => {
          for (let i = 0; i < 3; i++) {
            await env.sleep(10);
            env.log(`${env.now()} ${env.monotonic()}`);
          }
        },
      },
    }),
    plan({ faults: [{ id: "f", kind: "clock", node: "a", at: 15, jump: -500 }] }),
  );
  expect(logs(trace)).toEqual([
    [10, "a", "10 10"],
    [20, "a", "-480 20"],
    [30, "a", "-470 30"],
  ]);
});

test("a drifting node runs fast in all its clocks and in timers set from then on", async () => {
  const trace = await run(
    sim({
      nodes: {
        a: async (env) => {
          await env.sleep(20);
          env.log(`${env.now()} ${env.monotonic()}`);
          await env.sleep(20);
          env.log(`${env.now()} ${env.monotonic()}`);
        },
      },
    }),
    plan({ faults: [{ id: "f", kind: "clock", node: "a", at: 10, jump: 0, drift: 1 }] }),
  );
  expect(logs(trace)).toEqual([
    [20, "a", "30 30"],
    [30, "a", "50 50"],
  ]);
});

test("after a restart monotonic() starts over while now() keeps its error", async () => {
  const trace = await run(
    sim({ nodes: { a: (env) => env.log(`${env.now()} ${env.monotonic()}`) } }),
    plan({
      faults: [
        { id: "f1", kind: "clock", node: "a", at: 5, jump: 1000 },
        { id: "f2", kind: "crash", node: "a", at: 10, restartAfter: 10, disk: "keep" },
      ],
    }),
  );
  expect(logs(trace)).toEqual([
    [0, "a", "0 0"],
    [20, "a", "1020 0"],
  ]);
});

test("a paused node handles nothing, then everything it missed in order", async () => {
  const trace = await run(
    sim({
      nodes: {
        a: (env) => {
          env.onMessage((_from, msg) => env.log(`got ${msg.n}`));
          env.setTimer(20, () => env.log("timer"));
        },
        b: async (env) => {
          env.send("a", { n: 1 });
          await env.sleep(10);
          env.send("a", { n: 2 });
          await env.sleep(10);
          env.send("a", { n: 3 });
        },
      },
    }),
    plan({ faults: [{ id: "p", kind: "pause", node: "a", at: 8, duration: 40 }] }),
  );
  expect(logs(trace)).toEqual([
    [5, "a", "got 1"],
    [48, "a", "got 2"],
    [48, "a", "timer"],
    [48, "a", "got 3"],
  ]);
  const [pause] = events(trace, "pause");
  expect(events(trace, "resume")[0]?.cause).toBe(pause?.id);
});

test("overlapping pauses last until the later one ends", async () => {
  const trace = await run(
    sim({ nodes: { a: (env) => void env.setTimer(20, () => env.log("timer")) } }),
    plan({
      faults: [
        { id: "p1", kind: "pause", node: "a", at: 10, duration: 30 },
        { id: "p2", kind: "pause", node: "a", at: 15, duration: 10 },
      ],
    }),
  );
  expect(logs(trace)).toEqual([[40, "a", "timer"]]);
});

test("when the world heals, pauses end, crashed nodes restart and random loss stops", async () => {
  const trace = await run(
    sim({
      duration: 50,
      settle: 50,
      network: { base: 5, jitter: 20, loss: 1 },
      nodes: {
        a: (env) => env.onMessage(() => env.log("got")),
        b: async (env) => {
          env.log("boot");
          for (;;) {
            env.send("a", {});
            await env.sleep(10);
          }
        },
        c: (env) => env.log("boot"),
      },
    }),
    plan({
      jitter: "seeded",
      faults: [
        { id: "p", kind: "pause", node: "a", at: 1, duration: 1000 },
        { id: "c1", kind: "crash", node: "b", at: 5, restartAfter: 1000, disk: "keep" },
        { id: "c2", kind: "crash", node: "c", at: 5, restartAfter: null, disk: "keep" },
      ],
    }),
  );
  expect(logs(trace)).toEqual([
    [0, "b", "boot"],
    [0, "c", "boot"],
    [50, "b", "boot"],
    [55, "a", "got"],
    [65, "a", "got"],
    [75, "a", "got"],
    [85, "a", "got"],
    [95, "a", "got"],
  ]);
});

test("from the instant the world heals, partitions, drift and message faults have no effect", async () => {
  const trace = await run(
    sim({
      duration: 50,
      settle: 30,
      nodes: {
        a: async (env) => {
          await env.sleep(45);
          env.send("b", { type: "x" }); // arrives at 50, in the middle of the partition
          await env.sleep(10);
          env.send("b", { type: "x" });
          env.log(`${env.now()}`);
        },
        b: (env) => env.onMessage(() => env.log("got")),
      },
    }),
    plan({
      faults: [
        { id: "p", kind: "partition", at: 47, duration: 1000, groups: [["a"], ["b"]] },
        { id: "c", kind: "clock", node: "a", at: 48, jump: 0, drift: 1 },
        { id: "d", kind: "drop", message: "a>b#x#1" },
      ],
    }),
  );
  expect(logs(trace)).toEqual([
    [50, "b", "got"],
    [55, "a", "57"], // two ms gained while drifting, none since
    [60, "b", "got"],
  ]);
  expect(trace.stats.unusedFaults).toEqual(["d"]);
});

test("random numbers are private to a node and an incarnation", async () => {
  const seen: Record<string, number> = {};
  const nodes = (names: string[]) =>
    Object.fromEntries(
      names.map((name) => [
        name,
        (env: AnyEnv) => {
          seen[`${name}${env.incarnation}`] = env.random();
        },
      ]),
    );
  const faults = [
    { id: "c", kind: "crash" as const, node: "a", at: 5, restartAfter: 5, disk: "keep" as const },
  ];
  await run(sim({ nodes: nodes(["a", "b"]) }), plan({ faults }));
  expect(new Set(Object.values(seen)).size).toBe(3);
  const before = seen.a0;
  await run(sim({ nodes: nodes(["a"]) }), plan());
  expect(seen.a0).toBe(before);
});
