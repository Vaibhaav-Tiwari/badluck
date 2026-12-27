import { describe, expect, test } from "vitest";
import { type Fault, laneOf, run } from "../src/index.ts";
import { type AnyEnv, events, logs, plan, sim } from "./helpers.ts";

const receiver = (env: AnyEnv) =>
  env.onMessage((from, msg) => env.log(`${from} ${msg.type}${msg.n ?? ""}`));

/** `a` sends x0, y1, x2 to `b`, 10 ms apart. */
const trio = {
  a: async (env: AnyEnv) => {
    for (const [n, type] of ["x", "y", "x"].entries()) {
      env.send("b", { type, n });
      await env.sleep(10);
    }
  },
  b: receiver,
};

test("messages arrive after the base latency and are linked to their send", async () => {
  const trace = await run(sim({ nodes: trio }), plan());
  expect(logs(trace)).toEqual([
    [5, "b", "a x0"],
    [15, "b", "a y1"],
    [25, "b", "a x2"],
  ]);
  expect(events(trace, "send").map((e) => e.key)).toEqual(["a>b#x#0", "a>b#y#0", "a>b#x#1"]);
  expect(events(trace, "deliver").map((e) => e.cause)).toEqual(
    events(trace, "send").map((e) => e.id),
  );
});

describe("message faults", () => {
  const withFault = async (fault: Fault) =>
    logs(await run(sim({ nodes: trio }), plan({ faults: [fault] }))).map(([t, , text]) => [
      t,
      text,
    ]);

  test("drop", async () => {
    expect(await withFault({ id: "f", kind: "drop", message: "a>b#x#0" })).toEqual([
      [15, "a y1"],
      [25, "a x2"],
    ]);
  });

  test("delay, which can reorder", async () => {
    expect(await withFault({ id: "f", kind: "delay", message: "a>b#x#0", by: 13.5 })).toEqual([
      [15, "a y1"],
      [18.5, "a x0"],
      [25, "a x2"],
    ]);
  });

  test("duplicate", async () => {
    expect(await withFault({ id: "f", kind: "duplicate", message: "a>b#y#0", by: 2 })).toEqual([
      [5, "a x0"],
      [15, "a y1"],
      [17, "a y1"],
      [25, "a x2"],
    ]);
  });
});

describe("partitions", () => {
  const partition = async (fault: object) =>
    logs(
      await run(
        sim({ nodes: trio }),
        plan({ faults: [{ id: "p", kind: "partition", ...fault } as Fault] }),
      ),
    ).map(([, , text]) => text);

  test("cut messages between groups while they last", async () => {
    expect(await partition({ at: 8, duration: 10, groups: [["a"], ["b"]] })).toEqual([
      "a x0",
      "a x2",
    ]);
  });
  test("also cut messages already on the wire, and ones sent just before the end", async () => {
    expect(await partition({ at: 4, duration: 2, groups: [["a"], ["b"]] })).toEqual([
      "a y1",
      "a x2",
    ]);
    expect(await partition({ at: 9, duration: 2, groups: [["a"], ["b"]] })).toEqual([
      "a x0",
      "a x2",
    ]);
  });
  test("leave alone nodes in the same group, or in none", async () => {
    expect(await partition({ at: 0, duration: 99, groups: [["a", "b"], ["c"]] })).toHaveLength(3);
    expect(await partition({ at: 0, duration: 99, groups: [["a"], ["c"]] })).toHaveLength(3);
  });
  test("can be one-way", async () => {
    expect(await partition({ at: 0, duration: 99, oneWay: { from: ["a"], to: ["b"] } })).toEqual(
      [],
    );
    expect(
      await partition({ at: 0, duration: 99, oneWay: { from: ["b"], to: ["a"] } }),
    ).toHaveLength(3);
  });
});

test("random latency, loss and duplication follow the seed; calm switches them off", async () => {
  const scenario = sim({
    duration: 2000,
    network: { base: 5, jitter: 10, loss: 0.3, duplicate: 0.3 },
    nodes: {
      a: async (env) => {
        for (let i = 0; i < 100; i++) {
          env.send("b", { type: "x" });
          await env.sleep(10);
        }
      },
      b: receiver,
    },
  });
  const seeded = await run(scenario, plan({ jitter: "seeded" }));
  const lost = events(seeded, "drop").filter((e) => e.reason === "loss").length;
  expect(lost).toBeGreaterThan(15);
  expect(lost).toBeLessThan(50);
  expect(events(seeded, "duplicate").length).toBeGreaterThan(5);
  const latencies = events(seeded, "send").flatMap((e) => e.latency ?? []);
  expect(Math.min(...latencies)).toBeGreaterThanOrEqual(5);
  expect(Math.max(...latencies)).toBeLessThanOrEqual(15);
  expect(new Set(latencies).size).toBeGreaterThan(40);

  const other = await run(scenario, plan({ jitter: "seeded", seed: 2 }));
  expect(other.hash).not.toBe(seeded.hash);

  const calm = await run(scenario, plan({ jitter: "calm" }));
  expect(new Set(events(calm, "send").map((e) => e.latency))).toEqual(new Set([5]));
  expect(events(calm, "deliver")).toHaveLength(100);
});

test("messages are copied: neither side can reach the other's objects", async () => {
  const received: unknown[] = [];
  const trace = await run(
    sim({
      nodes: {
        a: (env) => {
          const msg = { list: [1] };
          env.send("b", msg);
          env.send("c", msg);
          msg.list.push(2);
        },
        b: (env) => env.onMessage((_f, msg) => void received.push(msg.list.push(9) && msg)),
        c: (env) => env.onMessage((_f, msg) => void received.push(msg)),
      },
    }),
    plan(),
  );
  expect(received).toEqual([{ list: [1, 9] }, { list: [1] }]);
  expect(events(trace, "send")[0]?.msg).toEqual({ list: [1] });
});

test("messages to a node that is down or not listening are dropped", async () => {
  const trace = await run(
    sim({
      nodes: {
        a: async (env) => {
          env.send("b", { type: "early" });
          await env.sleep(20);
          env.send("b", { type: "late" });
        },
        b: async (env) => {
          await env.sleep(10);
          receiver(env);
        },
      },
    }),
    plan({
      faults: [{ id: "c", kind: "crash", node: "b", at: 20, restartAfter: 50, disk: "keep" }],
    }),
  );
  expect(events(trace, "drop").map((e) => [e.key, e.reason])).toEqual([
    ["a>b#early#0", "not-listening"],
    ["a>b#late#0", "down"],
  ]);
});

test("sending to an unknown node or a non-JSON message is an exception in user code", async () => {
  const unknown = await run(sim({ nodes: { a: (env) => env.send("zz", {}) } }), plan());
  expect(unknown.violation).toMatchObject({ kind: "exception", name: "TypeError" });
  expect(unknown.violation?.message).toMatch(/zz/);
  const map = await run(sim({ nodes: { a: (env) => env.send("a", { m: new Map() }) } }), plan());
  expect(map.violation?.message).toMatch(/message\.m is a Map/);
});

test("scenario.tag labels messages", async () => {
  const scenario = sim({ nodes: trio, tag: (msg) => `n${msg.n}` });
  expect(events(await run(scenario, plan()), "send").map((e) => e.key)).toEqual([
    "a>b#n0#0",
    "a>b#n1#0",
    "a>b#n2#0",
  ]);
});

test("editing one message does not perturb unrelated ones", async () => {
  // c and d talk to each other and never hear from a or b.
  const chatter = (peer: string) => async (env: AnyEnv) => {
    env.onMessage(() => {});
    for (let i = 0; i < 30; i++) {
      env.send(peer, { type: env.random() < 0.5 ? "x" : "y" });
      await env.sleep(3);
    }
  };
  const scenario = sim({
    network: { base: 2, jitter: 20, loss: 0.1, duplicate: 0.1 },
    nodes: { a: chatter("b"), b: chatter("a"), c: chatter("d"), d: chatter("c") },
  });
  const seeded = plan({ jitter: "seeded" });
  const before = await run(scenario, seeded);
  const after = await run(scenario, {
    ...seeded,
    faults: [
      { id: "1", kind: "drop", message: "a>b#x#0" },
      { id: "2", kind: "crash", node: "b", at: 20, restartAfter: 10, disk: "keep" },
    ],
  });
  expect(after.hash).not.toBe(before.hash);
  const unrelated = (trace: typeof before) =>
    trace.events
      .filter((e) => e.node === "c" || e.node === "d")
      .map(({ id: _id, cause: _cause, prev: _prev, ...rest }) => rest);
  expect(unrelated(after)).toEqual(unrelated(before));
});

test("laneOf maps a client address to the client", () => {
  expect(laneOf("n1")).toBe("n1");
  expect(laneOf("alice/op3/1")).toBe("alice");
});
