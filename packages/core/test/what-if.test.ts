import { describe, expect, test } from "vitest";
import { editPlan, makePlan, type PlanEdit, run, whatIf } from "../src/index.ts";
import { reorder } from "./bugs.ts";
import { events, plan, sim } from "./helpers.ts";
import { stress } from "./stress-scenario.ts";

const relay = sim({
  nodes: {
    a: (env) => {
      env.send("b", { type: "x", n: 1 });
      env.setTimer(20, () => env.send("b", { type: "x", n: 2 }));
    },
    b: (env) => {
      const got: unknown[] = [];
      env.onMessage((_, msg) => {
        got.push((msg as { n: number }).n);
        env.observe(got);
      });
    },
  },
});

describe("each edit does what it says", () => {
  const first = "a>b#x#0";
  test.each([
    ["nothing", [], [1, 2]],
    ["drop", { kind: "drop", message: first }, [2]],
    ["delay", { kind: "delay", message: first, by: 30 }, [2, 1]],
    ["duplicate", { kind: "duplicate", message: first, by: 1 }, [1, 1, 2]],
    ["crash the sender", { kind: "crash", node: "a", at: 10 }, [1]],
    ["crash and restart", { kind: "crash", node: "a", at: 10, restartAfter: 5 }, [1, 1, 2]],
    ["pause the receiver", { kind: "pause", node: "b", at: 1, duration: 50 }, [1, 2]],
    [
      "two at once",
      [
        { kind: "drop", message: first },
        { kind: "delay", message: "a>b#x#1", by: 1 },
      ],
      [2],
    ],
  ] as [string, PlanEdit | PlanEdit[], number[]][])("%s", async (_, edit, expected) => {
    const trace = await run(relay, plan());
    const other = await whatIf(relay, trace, edit);
    expect(events(other, "observe").at(-1)!.state).toEqual(expected);
    expect(other.stats.unusedFaults).toEqual([]);
    expect(trace.plan.faults).toEqual([]);
  });
});

test("faults and operations can be taken away again", async () => {
  const fault = { id: "mine", kind: "drop", message: "a>b#x#0" } as const;
  const ops = [{ id: "op1", client: "c", at: 0, input: null }];
  const added = editPlan(plan({ ops }), { kind: "add-fault", fault });
  expect(added.faults).toEqual([fault]);
  expect(editPlan(added, { kind: "remove-fault", id: "mine" }).faults).toEqual([]);
  expect(editPlan(added, { kind: "remove-op", id: "op1" }).ops).toEqual([]);
});

test("new faults get ids of their own", () => {
  const drop = { kind: "drop", message: "m" } as const;
  const { faults } = editPlan(plan(), [drop, drop, drop]);
  expect(faults.map(({ id }) => id)).toEqual(["drop1", "drop2", "drop3"]);
});

test("mistakes are errors, not silently ignored", async () => {
  const trace = await run(relay, plan());
  const edits: [PlanEdit, RegExp][] = [
    [{ kind: "remove-fault", id: "nope" }, /no fault "nope"/],
    [{ kind: "remove-op", id: "nope" }, /no operation "nope"/],
    [{ kind: "crash", node: "nope", at: 1 }, /no node "nope"/],
  ];
  for (const [edit, message] of edits) {
    await expect(whatIf(relay, trace, edit)).rejects.toThrow(message);
  }
});

test("everything before the edit stays as it was, even with random latency", async () => {
  for (const scenario of [reorder, stress]) {
    const trace = await run(scenario, makePlan(scenario, 7));
    const sends = events(trace, "send").filter((send) => send.latency !== null);
    const send = sends[Math.floor(sends.length / 2)]!;
    const other = await whatIf(scenario, trace, { kind: "drop", message: send.key });
    expect(other.events.slice(0, send.id)).toEqual(trace.events.slice(0, send.id));
    expect(other.events[send.id]).toMatchObject({ key: send.key, latency: null });
  }
});
