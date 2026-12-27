import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  type AnyScenario,
  describeFault,
  diskAt,
  type Explanation,
  explain,
  type Fault,
  makePlan,
  type Plan,
  run,
  type Trace,
  type World,
} from "../src/index.ts";
import { bugs, reorder, stale, wal } from "./bugs.ts";
import { plan, sim } from "./helpers.ts";
import { stress } from "./stress-scenario.ts";

const tell = ({ summary, steps }: Explanation) => [
  summary,
  ...steps.map(({ event, t, text }) => `${t} #${event} ${text}`),
];
const op = (n: number, at: number, input: unknown) =>
  ({ id: `op${n}`, client: "alice", at, input }) as Plan["ops"][number];

describe("the story of", () => {
  test("a confirmed entry lost in a crash", async () => {
    const crash: Fault = {
      id: "crash1",
      kind: "crash",
      node: "db",
      at: 20,
      restartAfter: 10,
      disk: "lose-unsynced",
    };
    const trace = await run(wal, plan({ ops: [op(1, 0, "e1")], faults: [crash] }));
    expect(tell(explain(trace))).toMatchInlineSnapshot(`
      [
        "After a crash of db, at 30.1 ms: "confirmed entries stay" is violated: e1 is gone",
        "0 #2 alice started op1: "e1"",
        "10.1 #13 alice's op1 finished",
        "20 #14 the power failed on db (crash1); wal had changes that were not synced, and they are gone",
        "30 #15 db started again",
        "30.1 #17 db's read of wal completed",
        "30.1 #18 db's state became []",
        "30.1 #17 "confirmed entries stay" is violated: e1 is gone",
      ]
    `);
  });

  test("a late message", async () => {
    const delay: Fault = { id: "delay1", kind: "delay", message: "from>to#step#0", by: 10 };
    const ops = [op(1, 0, 1), op(2, 5, 2)];
    const trace = await run(reorder, plan({ ops, faults: [delay] }));
    expect(tell(explain(trace))).toMatchInlineSnapshot(`
      [
        "After a delay of the first "step" from from to to, at 20 ms: "in order" is violated: saw 2,1",
        "0 #2 alice started op1: 1",
        "0 #4 alice's op1 finished",
        "5 #5 alice started op2: 2",
        "5 #7 alice's op2 finished",
        "5 #8 from received step {"n":1} from alice, sent 5 ms earlier",
        "20 #14 to received step {"n":1} from from, sent 15 ms earlier and held up for 10 ms (delay1)",
        "20 #15 to's state became {"seen":[2,1]}",
        "20 #14 "in order" is violated: saw 2,1",
      ]
    `);
  });

  test("a stale read", async () => {
    const drop: Fault = { id: "drop1", kind: "drop", message: "a>b#copy#0" };
    const ops = [
      op(1, 0, { type: "write", value: 1, node: "a" }),
      op(2, 50, { type: "read", node: "b" }),
    ];
    const trace = await run(stale, plan({ ops, faults: [drop] }));
    expect(tell(explain(trace))).toMatchInlineSnapshot(`
      [
        "After the loss of the first "copy" from a to b, at 300 ms: the answers do not fit together: no order of the operations explains why alice's op2 {"type":"read","node":"b"} returned null; the ones before it fit as op1, leaving the state 1",
        "0 #2 alice started op1: {"type":"write","value":1,"node":"a"}",
        "5 #7 copy {"value":1} from a to b was lost (drop1)",
        "10 #10 alice's op1 finished and returned 1",
        "50 #11 alice started op2: {"type":"read","node":"b"}",
        "55 #14 b received read {"node":"b"} from alice, sent 5 ms earlier",
        "60 #16 alice received msg null from b, sent 5 ms earlier",
        "60 #17 alice's op2 finished and returned null",
        "300 #19 the answers do not fit together: no order of the operations explains why alice's op2 {"type":"read","node":"b"} returned null; the ones before it fit as op1, leaving the state 1",
      ]
    `);
  });

  test("something that never happened", async () => {
    const scenario = sim({
      nodes: {
        a: (env) => env.send("b", { type: "hello" }),
        b: (env) => env.onMessage(() => env.observe("greeted")),
      },
      eventually: { greeted: ({ nodes }) => nodes.b!.state === "greeted" || "b heard nothing" },
    });
    const faults: Fault[] = [
      { id: "cut", kind: "partition", at: 0, duration: 50, groups: [["a"], ["b"]] },
      { id: "nap", kind: "pause", node: "b", at: 10, duration: 5 },
      { id: "skew", kind: "clock", node: "b", at: 20, jump: -30 },
    ];
    const trace = await run(scenario, plan({ faults }));
    expect(tell(explain(trace))).toMatchInlineSnapshot(`
      [
        "After a network partition, a pause of b and a clock error on b, at 200 ms: "greeted" still does not hold at the end: b heard nothing",
        "0 #3 the network split into a and b (cut)",
        "5 #4 hello from a to b was lost in the network split (cut)",
        "10 #5 b froze (nap)",
        "15 #6 b woke up and caught up with what had arrived meanwhile",
        "20 #7 the clock of b jumped back by 30 ms (skew)",
        "50 #8 the network was whole again (cut)",
        "200 #10 "greeted" still does not hold at the end: b heard nothing",
      ]
    `);
  });

  test("an exception", async () => {
    const scenario = sim({
      nodes: {
        n: async (env) => {
          await env.disk.append("f", "x");
          throw new RangeError("too far");
        },
      },
    });
    expect(tell(explain(await run(scenario, plan())))).toMatchInlineSnapshot(`
      [
        "Without any injected fault, at 0.1 ms: n threw: too far (RangeError)",
        "0 #0 n started",
        "0.1 #2 n's append of f completed",
        "0.1 #2 n threw: too far (RangeError)",
      ]
    `);
  });

  test("a run without violation", async () => {
    expect(explain(await run(sim({}), plan()))).toEqual({
      summary: "Nothing went wrong in this run.",
      steps: [],
      omitted: 0,
    });
  });
});

describe("does not say what the trace does not show", () => {
  const failing = { eventually: { fine: () => "not fine" } };
  const texts = (trace: Trace) => explain(trace).steps.map(({ text }) => text);

  test("what a torn write left", async () => {
    const scenario = sim({
      ...failing,
      nodes: {
        n: async (env) => void (env.incarnation === 0 && (await env.disk.append("f", "ab"))),
      },
    });
    const disk = "torn";
    const crash: Fault = { id: "c", kind: "crash", node: "n", at: 10, restartAfter: null, disk };
    const said = new Map<string, string>();
    for (let seed = 0; seed < 40; seed++) {
      const trace = await run(scenario, plan({ seed, faults: [crash] }));
      const event = trace.events.find(({ kind }) => kind === "crash")!.id;
      const left = diskAt(trace, "n", event)[0]?.current ?? "no file";
      const text = texts(trace)[0]!.split("; ")[1]!;
      expect(said.get(left) ?? text).toBe(text);
      said.set(left, text);
    }
    expect(Object.fromEntries(said)).toEqual({
      "no file": "f had changes that were not synced, and they are gone",
      "": "f had changes that were not synced, and only part of them survived",
      a: "f had changes that were not synced, and only part of them survived",
      ab: "f had changes that were not synced, but they survived",
    });
  });

  test("where a delayed message is", async () => {
    const scenario = sim({
      ...failing,
      nodes: { a: (env) => env.send("b", { type: "hi" }), b: () => {} },
    });
    const late = (by: number): Fault => ({ id: "d", kind: "delay", message: "a>b#hi#0", by });
    const lost = await run(scenario, plan({ faults: [late(10)] }));
    expect(texts(lost)).toEqual([
      "hi from a to b was lost, because b was not waiting for it",
      expect.stringContaining("not fine"),
    ]);
    const underway = await run(scenario, plan({ faults: [late(1000)] }));
    expect(texts(underway)[0]).toBe(
      "hi from a to b was held up for 1000 ms (d) and is still on its way",
    );
    // It has arrived, but nobody there was awake to see it.
    const nap: Fault = { id: "p", kind: "pause", node: "b", at: 1, duration: 50 };
    const early = { ...failing, invariants: { early: ({ t }: World) => t < 30 || "stop" } };
    const ops = [op(1, 30, null)];
    const waiting = await run({ ...scenario, ...early }, plan({ ops, faults: [late(10), nap] }));
    expect(texts(waiting)).toContain(
      "hi from a to b was held up for 10 ms (d) and waits for b to wake up",
    );
  });

  test("why a message was lost", async () => {
    const lossy = { base: 5, jitter: 0, loss: 1 };
    const scenario = sim({
      ...failing,
      nodes: { a: (env) => env.send("b", { type: "hi" }), b: (env) => env.onMessage(() => {}) },
    });
    const why = async (parts: Partial<Plan>, network = lossy) => {
      const trace = await run({ ...scenario, network }, plan(parts));
      return texts(trace).find((text) => text.includes("was lost"));
    };
    const crash: Fault = {
      id: "c",
      kind: "crash",
      node: "b",
      at: 1,
      restartAfter: null,
      disk: "keep",
    };
    const drop: Fault = { id: "d", kind: "drop", message: "a>b#hi#0" };
    const calm = { ...lossy, loss: 0 };
    expect(await why({ faults: [crash] }, calm)).toMatch(/lost, because b was down$/);
    expect(await why({ faults: [drop] }, calm)).toMatch(/lost \(d\)$/);
    expect(await why({ jitter: "seeded" })).toMatch(/lost by chance$/);
  });

  test("that a fault without effect had a part in it", async () => {
    const fault: Fault = { id: "d", kind: "drop", message: "a>b#no-such#0" };
    const trace = await run(sim(failing), plan({ faults: [fault] }));
    expect(explain(trace).summary).toMatch(/^Without any injected fault/);
  });

  test("that the network is whole while another split goes on", async () => {
    const scenario = sim({ ...failing, nodes: { a: () => {}, b: () => {} } });
    const cut = (id: string, at: number, duration: number): Fault => ({
      id,
      kind: "partition",
      at,
      duration,
      groups: [["a"], ["b"]],
    });
    const trace = await run(scenario, plan({ faults: [cut("p", 1, 5), cut("q", 2, 20)] }));
    expect(texts(trace).slice(2, 4)).toEqual([
      "a network split was over (p), but not the only one",
      "the network was whole again (q)",
    ]);
  });

  test("that what others did during a pause led to it", async () => {
    const scenario = sim({
      nodes: {
        sleepy: async (env) => {
          await env.disk.append("f", "x");
          env.observe("bad");
        },
        busy: async (env) => {
          for (;;) {
            await env.sleep(3);
            env.observe(env.now());
          }
        },
      },
      invariants: { fine: ({ nodes }) => nodes.sleepy!.state !== "bad" || "bad" },
    });
    const pause: Fault = { id: "p", kind: "pause", node: "sleepy", at: 0.05, duration: 10 };
    const trace = await run(scenario, plan({ faults: [pause] }));
    expect(trace.violation!.t).toBe(10.05);
    expect(explain(trace).steps.filter(({ node }) => node === "busy")).toEqual([]);
  });

  test("which message it was", () => {
    const named = (message: string) => describeFault({ id: "x", kind: "drop", message });
    // Numbers count per operation and request, not per client.
    expect(named("alice/op5/1>db#add#0")).toBe('the first "add" from alice (op5) to db is lost');
    expect(named("alice/op5/2>db#add#0")).toBe(
      'the first "add" from alice (op5, request 2) to db is lost',
    );
    expect(named("db>alice/op5/1#ok#1")).toBe('the 2nd "ok" from db to alice (op5) is lost');
    expect(named("a>b#user#created#0")).toBe('the first "user#created" from a to b is lost');
  });
});

test("what a long partition swallows does not crowd out the operations", async () => {
  const scenario = sim({
    nodes: {
      a: async (env) => {
        for (;;) {
          env.send("b", { type: "beat" });
          await env.sleep(2);
        }
      },
      b: () => {},
    },
    eventually: { fine: () => "not fine" },
  });
  const cut: Fault = { id: "p", kind: "partition", at: 0, duration: 90, groups: [["a"], ["b"]] };
  const trace = await run(scenario, plan({ ops: [op(1, 1, "x")], faults: [cut] }));
  const { steps, omitted } = explain(trace);
  const texts = steps.map(({ text }) => text);
  expect(texts).toContain('alice started op1: "x"');
  expect(texts).toContain("the network split into a and b (p)");
  expect(texts.filter((text) => text.includes("was lost")).length).toBe(8);
  expect(omitted).toBeGreaterThan(30);
});

test("a long story is cut short, and says so", async () => {
  // Every operation is confirmed, and one message in a hundred is what matters.
  const ops = Array.from({ length: 60 }, (_, i) => op(i, i, `e${i}`));
  const crash: Fault = {
    id: "crash1",
    kind: "crash",
    node: "db",
    at: 100,
    restartAfter: 10,
    disk: "lose-unsynced",
  };
  const trace = await run(wal, plan({ ops, faults: [crash] }));
  const { steps, omitted } = explain(trace, { maxSteps: 12 });
  expect(steps).toHaveLength(12);
  expect(omitted).toBeGreaterThan(50);
  const kinds = steps.map(({ event }) => trace.events[event]!.kind);
  expect(kinds).toContain("crash");
  expect(steps.at(-1)!.text).toContain("confirmed entries stay");
});

/** The definition of the causal past, written down again. */
function past(
  trace: Trace,
  from: readonly number[],
  links: ("cause" | "prev")[] = ["cause", "prev"],
): Set<number> {
  const seen = new Set<number>();
  const visit = (id: number | null) => {
    if (id === null || seen.has(id)) return;
    seen.add(id);
    for (const link of links) visit(trace.events[id]![link]);
  };
  from.forEach(visit);
  return seen;
}

test("property: steps are in order, refer to real events, and only claim real causes", async () => {
  const failingStress: AnyScenario = {
    ...stress,
    invariants: { early: ({ t, events }) => t < 200 || events.length < 90 || "enough" },
  };
  let explained = 0;
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...bugs, failingStress),
      fc.nat(1e6),
      async (scenario, seed) => {
        const messages = ["n1>n2#copy#0", "n2>n1#copy#0", "from>to#step#0", "a>b#copy#0"];
        const trace = await run(scenario, makePlan(scenario, seed, { messages }));
        if (trace.violation === null) return;
        explained++;
        const { summary, steps } = explain(trace);
        expect(summary + steps.map((s) => s.text).join()).not.toMatch(
          /undefined|\[object|NaN|null ms/,
        );
        expect(steps.length).toBeGreaterThan(0);
        expect(steps.length).toBeLessThanOrEqual(25);
        for (const [i, step] of steps.entries()) {
          const event = trace.events[step.event]!;
          expect([step.t, step.node]).toEqual([event.t, event.node]);
          if (i > 0 && i < steps.length - 1)
            expect(step.event).toBeGreaterThanOrEqual(steps[i - 1]!.event);
          for (const id of step.related) expect(trace.events[id]).toBeDefined();
        }
        const { event, linearization, kind } = trace.violation;
        const lasts = new Map(trace.events.map((e) => [e.node, e.id]));
        const roots =
          linearization !== undefined
            ? trace.events
                .filter((e) => e.kind === "respond" && e.op === linearization.stuck)
                .map((e) => e.id)
            : kind === "eventually"
              ? [...lasts.values()]
              : trace.events.slice(event).flatMap((e, _, tail) => {
                  // A disk operation that finished during a pause: only what followed from it.
                  const { node, kind } = tail[0]!;
                  const waited =
                    kind === "disk-done" &&
                    tail.some((x) => x.kind === "resume" && x.node === node);
                  return !waited || past(trace, [e.id], ["cause"]).has(event) ? [e.id] : [];
                });
        const causes = past(trace, roots);
        for (const step of steps.slice(0, -1)) {
          if (step.causal) expect(causes, step.text).toContain(step.event);
          else expect(causes, step.text).not.toContain(step.event);
        }
      },
    ),
    { numRuns: 200 },
  );
  expect(explained).toBeGreaterThan(50);
});

test("faults read like sentences", () => {
  const faults: Fault[] = [
    { id: "1", kind: "crash", node: "n", at: 5, restartAfter: null, disk: "keep" },
    { id: "2", kind: "crash", node: "n", at: 5, restartAfter: 7, disk: "torn" },
    { id: "3", kind: "pause", node: "n", at: 5, duration: 7 },
    { id: "4", kind: "partition", at: 5, duration: 7, groups: [["a", "b"], ["c"]] },
    { id: "5", kind: "partition", at: 5, duration: 7, oneWay: { from: ["a"], to: ["c"] } },
    { id: "6", kind: "clock", node: "n", at: 5, jump: 9 },
    { id: "7", kind: "clock", node: "n", at: 5, jump: 0, drift: -0.02 },
    { id: "8", kind: "drop", message: "a>b#vote#0" },
    { id: "9", kind: "delay", message: "alice/op1/1>b#put#2", by: 3 },
    { id: "10", kind: "duplicate", message: "a>b#vote#1" },
  ];
  expect(faults.map(describeFault)).toMatchInlineSnapshot(`
    [
      "at 5 ms, n crashes, keeping its disk; it stays down",
      "at 5 ms, the power fails on n, keeping only part of what is not synced; it starts again after 7 ms",
      "at 5 ms, n freezes for 7 ms",
      "at 5 ms, the network splits into a+b and c, for 7 ms",
      "at 5 ms, messages from a no longer reach c, for 7 ms",
      "at 5 ms, the clock of n jumps ahead by 9 ms",
      "at 5 ms, the clock of n runs 2% too slow",
      "the first "vote" from a to b is lost",
      "the 3rd "put" from alice (op1) to b is held up for 3 ms",
      "the 2nd "vote" from a to b arrives twice",
    ]
  `);
});

test("values can be written in another way", async () => {
  const trace = await run(
    wal,
    plan({
      ops: [op(1, 0, "e1")],
      faults: [
        {
          id: "crash1",
          kind: "crash",
          node: "db",
          at: 20,
          restartAfter: 10,
          disk: "lose-unsynced",
        },
      ],
    }),
  );
  const texts = explain(trace, { value: () => "VALUE" }).steps.map(({ text }) => text);
  expect(texts).toContain("alice started op1 (VALUE)");
  expect(texts).toContain("db's state became VALUE");
});
