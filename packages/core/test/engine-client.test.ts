import { describe, expect, test } from "vitest";
import { Indeterminate, type Op, RequestTimeout, run } from "../src/index.ts";
import { type AnyEnv, events, logs, plan, sim } from "./helpers.ts";

const op = (id: string, at: number, input: Op["input"] = null, client = "alice"): Op => ({
  id,
  client,
  at,
  input,
});
const echo = (env: AnyEnv) => env.onMessage((from, msg) => env.send(from, { echo: msg }));

test("operations become history entries with their times and outputs", async () => {
  const trace = await run(
    sim({ nodes: { a: echo }, client: (env, o) => env.request("a", o.input) }),
    plan({ ops: [op("op1", 10, "hi"), op("op2", 12, { n: 1 }, "bob")] }),
  );
  expect(trace.history).toEqual([
    {
      op: "op1",
      client: "alice",
      input: "hi",
      start: 10,
      status: "ok",
      end: 20,
      output: { echo: "hi" },
    },
    {
      op: "op2",
      client: "bob",
      input: { n: 1 },
      start: 12,
      status: "ok",
      end: 22,
      output: { echo: { n: 1 } },
    },
  ]);
  const [invoke] = events(trace, "invoke");
  expect(invoke).toMatchObject({ node: "alice", op: "op1", input: "hi" });
  expect(events(trace, "send")[0]).toMatchObject({ node: "alice", cause: invoke?.id });
  expect(events(trace, "send")[0]?.key).toBe("alice/op1/1>a#msg#0");
});

test("a timeout, Indeterminate or never finishing leaves the outcome unknown", async () => {
  const trace = await run(
    sim({
      nodes: { a: () => {} },
      client: async (env, o) => {
        if (o.input === "timeout") return env.request("a", {}, { timeout: 7 });
        if (o.input === "throw") throw new Indeterminate("who knows");
        return env.request("a", {});
      },
    }),
    plan({ ops: [op("op1", 1, "timeout"), op("op2", 1, "throw"), op("op3", 1, "hang")] }),
  );
  expect(trace.violation).toBe(null);
  expect(trace.history.map((h) => [h.status, h.end, h.status === "unknown" && h.reason])).toEqual([
    ["unknown", null, "request timed out"],
    ["unknown", null, "who knows"],
    ["unknown", null, "still running"],
  ]);
  expect(events(trace, "give-up").map((e) => e.t)).toEqual([1, 8]);
});

test("a late reply to one request is not mistaken for the reply to the next", async () => {
  const trace = await run(
    sim({
      nodes: { a: echo },
      client: async (env) => {
        try {
          return await env.request("a", 1, { timeout: 12 });
        } catch (error) {
          expect(error).toBeInstanceOf(RequestTimeout);
          return await env.request("a", 2);
        }
      },
    }),
    plan({
      ops: [op("op1", 0)],
      faults: [{ id: "d", kind: "delay", message: "alice/op1/1>a#msg#0", by: 5 }],
    }),
  );
  expect(trace.history[0]).toMatchObject({ output: { echo: 2 }, end: 22 });
  expect(events(trace, "drop").map((e) => e.reason)).toEqual(["not-listening"]);
});

test("another node may answer on behalf of the one asked", async () => {
  const trace = await run(
    sim({
      nodes: {
        a: (env) => env.onMessage((from) => env.send("b", { answer: from })),
        b: (env) => env.onMessage((_from, msg) => env.send(msg.answer, "from b")),
      },
      client: (env) => env.request("a", {}),
    }),
    plan({ ops: [op("op1", 0)] }),
  );
  expect(trace.history[0]).toMatchObject({ output: "from b", end: 15 });
});

test("a partition can name a client", async () => {
  const trace = await run(
    sim({ nodes: { a: echo }, client: (env) => env.request("a", 1) }),
    plan({
      ops: [op("op1", 1), op("op2", 1, null, "bob")],
      faults: [{ id: "p", kind: "partition", at: 0, duration: 99, groups: [["alice"], ["a"]] }],
    }),
  );
  expect(trace.history.map((h) => h.status)).toEqual(["unknown", "ok"]);
});

test("an operation that is over can do nothing more", async () => {
  const trace = await run(
    sim({
      nodes: { a: (env) => env.onMessage((_f, msg) => env.log(`got ${msg}`)) },
      client: async (env) => {
        void env.sleep(10).then(() => env.send("a", "late"));
        env.send("a", "in time");
        return null;
      },
    }),
    plan({ ops: [op("op1", 0)] }),
  );
  expect(logs(trace)).toEqual([[5, "a", "got in time"]]);
});

describe("checks", () => {
  test("an invariant stops the run at the event that broke it", async () => {
    const trace = await run(
      sim({
        nodes: {
          a: async (env) => {
            for (let n = 0; ; n++) {
              env.observe({ n });
              await env.sleep(10);
            }
          },
        },
        invariants: {
          small: (world) => (world.nodes.a?.state?.n ?? 0) < 3 || `n is ${world.nodes.a?.state.n}`,
        },
      }),
      plan(),
    );
    const fire = events(trace, "timer-fire").at(-1)!;
    expect(trace.violation).toEqual({
      kind: "invariant",
      name: "small",
      message: "n is 3",
      event: fire.id,
      t: 30,
    });
    expect(trace.stats.time).toBe(30);
  });

  test("invariants see who is up, paused and what each incarnation observed", async () => {
    const seen: string[] = [];
    await run(
      sim({
        nodes: {
          a: async (env) => {
            if (env.incarnation === 0) env.observe({ hello: true });
          },
        },
        invariants: {
          spy: ({ t, nodes: { a } }) => {
            const line = `${t} ${JSON.stringify(a)}`;
            if (seen.at(-1)?.replace(/^\S+ /, "") !== JSON.stringify(a)) seen.push(line);
            return true;
          },
        },
      }),
      plan({
        faults: [
          { id: "p", kind: "pause", node: "a", at: 5, duration: 5 },
          { id: "c", kind: "crash", node: "a", at: 20, restartAfter: 5, disk: "keep" },
        ],
      }),
    );
    expect(seen).toEqual([
      '0 {"up":true,"paused":false,"incarnation":0,"state":{"hello":true}}',
      '5 {"up":true,"paused":true,"incarnation":0,"state":{"hello":true}}',
      '10 {"up":true,"paused":false,"incarnation":0,"state":{"hello":true}}',
      '20 {"up":false,"paused":false,"incarnation":0,"state":null}',
      '25 {"up":true,"paused":false,"incarnation":1,"state":null}',
    ]);
  });

  test("eventually is checked once, after faults healed and the system had time to settle", async () => {
    const times: number[] = [];
    const trace = await run(
      sim({
        nodes: { a: () => {} },
        duration: 40,
        eventually: {
          converged: ({ t }) => {
            times.push(t);
            return "never happened";
          },
        },
      }),
      plan(),
    );
    expect(times).toEqual([80]);
    expect(trace.violation).toMatchObject({ kind: "eventually", name: "converged", t: 80 });
    expect(trace.events.at(-1)).toMatchObject({ kind: "end", id: trace.violation?.event });
  });

  test("an uncaught error in node or client code is a violation", async () => {
    const inNode = await run(
      sim({
        nodes: {
          a: async (env) => {
            await env.sleep(3);
            throw new RangeError("boom");
          },
        },
      }),
      plan(),
    );
    expect(inNode.violation).toMatchObject({ kind: "exception", name: "RangeError", t: 3 });
    expect(inNode.violation?.message).toContain("boom");
    expect(events(inNode, "exception")[0]).toMatchObject({ node: "a", name: "RangeError" });

    const inClient = await run(
      sim({
        client: async () => {
          throw new Error("oops");
        },
      }),
      plan({ ops: [op("op1", 1)] }),
    );
    expect(inClient.violation).toMatchObject({ kind: "exception", name: "Error", t: 1 });
  });

  test("a check that throws is a mistake in the scenario, not a violation", async () => {
    const scenario = sim({
      invariants: {
        broken: () => {
          throw new Error("typo");
        },
      },
      nodes: { a: () => {} },
    });
    await expect(run(scenario, plan())).rejects.toMatchObject({ code: "scenario-threw" });
  });
});
