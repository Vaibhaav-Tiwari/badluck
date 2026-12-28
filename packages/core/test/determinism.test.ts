import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { expect, test } from "vitest";
import { diskAt, type Fault, makePlan, type Plan, replay, run, type Trace } from "../src/index.ts";
import { events } from "./helpers.ts";
import { stress } from "./stress-scenario.ts";

const node = fc.constantFrom("n1", "n2", "n3", "n4");
const at = fc.integer({ min: 0, max: 420 });
const duration = fc.integer({ min: 0, max: 200 });
const message = fc
  .tuple(node, node, fc.constantFrom("copy", "ack"), fc.nat(5))
  .map(([from, to, tag, n]) => `${from}>${to}#${tag}#${n}`);

/** Plans nobody would draw: everything at once, at colliding times, on the same node. */
const fault = fc.oneof(
  fc.record({
    kind: fc.constant("crash"),
    node,
    at,
    restartAfter: fc.option(duration),
    disk: fc.constantFrom("keep", "lose-unsynced", "torn"),
  }),
  fc.record({ kind: fc.constant("pause"), node, at, duration }),
  fc.record({
    kind: fc.constant("partition"),
    at,
    duration,
    groups: fc.constant([
      ["n1", "alice"],
      ["n2", "n3"],
    ]),
  }),
  fc.record({ kind: fc.constant("clock"), node, at, jump: fc.integer({ min: -500, max: 500 }) }),
  fc.record({ kind: fc.constantFrom("drop", "duplicate"), message }),
  fc.record({ kind: fc.constant("delay"), message, by: duration }),
);
const anyPlan: fc.Arbitrary<Plan> = fc
  .record({
    seed: fc.integer(),
    jitter: fc.constantFrom("seeded" as const, "calm" as const),
    faults: fc.array(fault, { maxLength: 12 }),
  })
  .map(({ seed, jitter, faults }) => ({
    ...makePlan(stress, seed),
    jitter,
    faults: faults.map((f, i) => ({ ...f, id: `f${i}` }) as Fault),
  }));

test("the same plan gives the same trace 100 times", async () => {
  const messages = ["n1>n2#copy#0", "n2>n1#ack#0"];
  const plan = makePlan(stress, 11, { messages });
  const hashes = new Set<string>();
  for (let i = 0; i < 100; i++) hashes.add((await run(stress, plan)).hash);
  expect(hashes.size).toBe(1);
});

test("different seeds give different traces", async () => {
  const hashes = new Set<string>();
  for (let seed = 0; seed < 50; seed++) {
    hashes.add((await run(stress, makePlan(stress, seed))).hash);
  }
  expect(hashes.size).toBe(50);
});

test("property: any plan replays to the same trace, and the trace is well-formed", async () => {
  await fc.assert(
    fc.asyncProperty(anyPlan, async (plan) => {
      await checkReplay(plan);
    }),
    { numRuns: 300 },
  );
});

test("a line written after a torn one does not stop the plan from replaying", async () => {
  // Found by the property above. The first crash cuts "x=89" short to "x=8", the node appends
  // "x=89" to that, and after the second crash it reads both as one line.
  const trace = await checkReplay({
    version: 1,
    seed: 1448490136,
    jitter: "seeded",
    ops: [
      { id: "op1", client: "alice", at: 25, input: { key: "y", value: 86 } },
      { id: "op2", client: "alice", at: 28, input: { key: "x", value: 89 } },
      { id: "op3", client: "alice", at: 32, input: { key: "x", value: 43 } },
      { id: "op4", client: "bob", at: 45, input: { key: "x", value: 9 } },
      { id: "op5", client: "alice", at: 70, input: { key: "y", value: 33 } },
      { id: "op6", client: "bob", at: 96, input: { key: "x", value: 1 } },
      { id: "op7", client: "alice", at: 124, input: { key: "y", value: 60 } },
      { id: "op8", client: "bob", at: 189, input: { key: "y", value: 37 } },
    ],
    faults: [
      { kind: "clock", node: "n1", at: 0, jump: 0, id: "f0" },
      { kind: "crash", node: "n3", at: 0, restartAfter: null, disk: "keep", id: "f1" },
      { kind: "pause", node: "n1", at: 8, duration: 26, id: "f2" },
      { kind: "crash", node: "n1", at: 50, restartAfter: 0, disk: "torn", id: "f3" },
      { kind: "crash", node: "n1", at: 52, restartAfter: 76, disk: "keep", id: "f4" },
    ],
  });
  const second = events(trace, "crash").find((e) => e.fault === "f4")!;
  const log = diskAt(trace, "n1", second.id).find((f) => f.path === "log");
  expect(log?.current).toBe("x=8x=89\n");
});

async function checkReplay(plan: Plan): Promise<Trace> {
  const trace = await run(stress, plan);
  expect(trace.violation).toBe(null);
  expect(await replay(stress, JSON.parse(JSON.stringify(trace)))).toEqual(trace);
  checkStructure(trace);
  return trace;
}

/** Rules every trace must obey, derived from the trace alone. */
function checkStructure(trace: Trace): void {
  const last = new Map<string, number>();
  const up = new Map<string, boolean>();
  const paused = new Map<string, boolean>();
  let t = 0;
  trace.events.forEach((event, index) => {
    expect(event.id).toBe(index);
    expect(event.t).toBeGreaterThanOrEqual(t);
    t = event.t;
    if (event.cause !== null) expect(event.cause).toBeLessThan(index);
    if (event.node === null) return;
    expect(event.prev).toBe(last.get(event.node) ?? null);
    last.set(event.node, index);
    if (event.node === "alice" || event.node === "bob") return;

    if (event.kind === "boot") up.set(event.node, true);
    else if (event.kind === "crash") {
      up.set(event.node, false);
      paused.set(event.node, false);
    } else if (event.kind === "pause") paused.set(event.node, true);
    else if (event.kind === "resume") paused.set(event.node, false);
    else if (event.kind !== "clock" && event.kind !== "drop" && event.kind !== "disk-done") {
      // A node that is down or paused does nothing at all.
      expect([event.kind, up.get(event.node), paused.get(event.node) ?? false]).toEqual([
        event.kind,
        true,
        false,
      ]);
    }
  });
  // Every message is accounted for: delivered, dropped, or still on its way.
  const { sent, delivered, dropped } = trace.stats;
  const copies = sent + events(trace, "duplicate").length;
  expect(delivered).toBe(events(trace, "deliver").length);
  expect(dropped).toBe(events(trace, "drop").length);
  expect(delivered + dropped).toBeLessThanOrEqual(copies);
}

test("property: removing a fault that never applied changes nothing", async () => {
  await fc.assert(
    fc.asyncProperty(anyPlan, async (plan) => {
      const trace = await run(stress, plan);
      const unused = new Set(trace.stats.unusedFaults);
      const smaller = { ...plan, faults: plan.faults.filter((f) => !unused.has(f.id)) };
      expect((await run(stress, smaller)).hash).toBe(trace.hash);
    }),
    { numRuns: 100 },
  );
});

test("property: before a fault strikes, the run is the same as without it", async () => {
  await fc.assert(
    fc.asyncProperty(anyPlan, fc.nat(), async (plan, pick) => {
      const timed = plan.faults.filter((f) => "at" in f);
      if (timed.length === 0) return;
      const removed = timed[pick % timed.length] as Extract<Fault, { at: number }>;
      const strip = (trace: Trace) => trace.events.filter((e) => e.t < removed.at);
      const without = { ...plan, faults: plan.faults.filter((f) => f !== removed) };
      expect(strip(await run(stress, without))).toEqual(strip(await run(stress, plan)));
    }),
    { numRuns: 100 },
  );
});

test("property: diskAt agrees with what nodes read back", async () => {
  await fc.assert(
    fc.asyncProperty(anyPlan, async (plan) => {
      const trace = await run(stress, plan);
      for (const log of events(trace, "log")) {
        // `files` was listed when the "list" operation started: two events before the log line.
        const listed = (log.data as { files: string[] }).files;
        const done = trace.events[log.cause!]!;
        const present = diskAt(trace, log.node!, done.cause!).filter((f) => f.current !== null);
        expect(present.map((f) => f.path)).toEqual(listed);
      }
    }),
    { numRuns: 50 },
  );
});

const script = fileURLToPath(new URL("../scripts/hashes.ts", import.meta.url));
const hasBun = spawnSync("bun", ["--version"]).status === 0;

test.skipIf(!hasBun)("Node and Bun produce the same hashes", () => {
  const print = (runtime: string) => execFileSync(runtime, [script, "50"], { encoding: "utf8" });
  const inNode = print(process.execPath);
  expect(inNode.trim().split("\n")).toHaveLength(50);
  expect(print("bun")).toBe(inNode);
});
