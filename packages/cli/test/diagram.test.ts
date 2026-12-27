import { exhibits } from "@badluck/museum";
import { type AnyScenario, makePlan, type Plan, run } from "badluck";
import { expect, test } from "vitest";
import { diagram } from "../src/diagram.ts";

const relay: AnyScenario = {
  name: "relay",
  nodes: {
    a: (env) => env.onMessage((_, msg) => env.send("c", msg)),
    b: () => {},
    c: (env) => env.onMessage((_, msg) => env.send("b", msg)),
  },
  client: async (env, { input }) => {
    env.send("a", { type: "note", input });
    return input;
  },
  workload: (gen) => gen.ops({ count: 40, clients: ["alice"], input: (_, i) => i }),
  faults: { crash: { max: 1 } },
  duration: 100,
};
const plan = (parts: Partial<Plan>): Plan => ({
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [{ id: "op1", client: "alice", at: 0, input: 7 }],
  faults: [],
  ...parts,
});

test("messages, losses, crashes and pauses", async () => {
  const faults: Plan["faults"] = [
    { id: "crash1", kind: "crash", node: "c", at: 12, restartAfter: 20, disk: "keep" },
    { id: "pause1", kind: "pause", node: "a", at: 20, duration: 30 },
    { id: "drop1", kind: "drop", message: "alice/op2>a#note#0" },
  ];
  const ops = [...plan({}).ops, { id: "op2", client: "alice", at: 14, input: 8 }];
  expect(`\n${diagram(await run(relay, plan({ faults, ops })))}\n`).toMatchInlineSnapshot(`
    "
    ms  alice    a        b        c
     0  ┬        │        │        │  op1 starts 7
     0  ┴        │        │        │  op1 done → 7
     5  │──note─▶│        │        │
    10  │        │──────note──────▶│
    12  │        │        │        ✗  c crashes (crash1)
    14  ┬        │        │           op2 starts 8
    14  │──note─✗│        │           drop1
    14  ┴        │        │           op2 done → 8
    15  │        │        │✗─note──   nobody listens
    20  │        ◌        │           a freezes (pause1)
    32  │        ┆        │        ○  c restarts
    50  │        ○        │        │  a wakes up
    "
  `);
});

test("fits the width and the number of rows, and says what it left out", async () => {
  const trace = await run(relay, makePlan(relay, 1));
  for (const width of [50, 80, 120]) {
    const lines = diagram(trace, { width, maxRows: 15 }).split("\n");
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(width);
    expect(lines.filter((line) => !line.includes("not shown")).length).toBeLessThanOrEqual(16);
    expect(lines.join("\n")).toMatch(/\d+ not shown/);
  }
});

test("a long run is shown around what matters, not by its uneventful end", async () => {
  const chatty: AnyScenario = {
    ...relay,
    nodes: {
      a: async (env) => {
        for (;;) {
          await env.sleep(1);
          env.send("b", { type: "hello" });
        }
      },
      b: (env) => env.onMessage(() => {}),
    },
    client: async () => null,
    eventually: { fine: () => "not fine" },
  };
  const crash = { kind: "crash", node: "b", restartAfter: 1, disk: "keep" } as const;
  const faults = [{ id: "crash1", at: 60, ...crash }];
  const ops = [{ id: "op1", client: "alice", at: 30, input: null }];
  const lines = diagram(await run(chatty, plan({ faults, ops }))).split("\n");
  const at = (text: string) => lines.findIndex((line) => line.includes(text));
  for (const text of ["op1 starts", "b crashes", "b restarts"]) {
    // With what came right before and after.
    expect(lines[at(text) - 1]).toMatch(/hello|crashes/);
  }
  expect(lines.filter((line) => line.includes("hello")).length).toBeLessThanOrEqual(24);
  expect(lines.at(-1)).toContain('✗ "fine" does not hold');
});

test("every exhibit can be drawn", async () => {
  for (const { broken, plan } of exhibits) {
    const text = diagram(await run(broken, plan));
    expect(text).toContain("✗");
    expect(text).not.toMatch(/undefined|NaN/);
  }
});
