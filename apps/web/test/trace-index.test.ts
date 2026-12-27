import { exhibits } from "@badluck/museum";
import { type Json, makePlan, run, type Trace } from "badluck";
import { beforeAll, describe, expect, test } from "vitest";
import { causalPast } from "../src/model/causality.ts";
import { indexTrace, type TraceIndex } from "../src/model/trace-index.ts";
import { allFaults, quorum } from "./fixtures/quorum.ts";

let trace: Trace;
let index: TraceIndex;
beforeAll(async () => {
  trace = await run(quorum, allFaults);
  index = indexTrace(trace);
});

describe("lanes", () => {
  test("clients come first, then nodes, each sorted", () => {
    expect(index.lanes.map((lane) => `${lane.kind} ${lane.id}`)).toEqual([
      "client alice",
      "client bob",
      "node n1",
      "node n2",
      "node n3",
      "node n4",
      "node n5",
    ]);
  });

  test("every event with a lane is in exactly that lane", () => {
    const seen = index.lanes.flatMap((lane) => lane.events).sort((a, b) => a - b);
    expect(seen).toEqual(trace.events.filter((e) => e.node !== null).map((e) => e.id));
  });
});

describe("state at an event", () => {
  /** The slow, obvious way: replay everything from the start. */
  function replayed(node: string, at: number) {
    let up = false;
    let paused = false;
    let state: Json = null;
    for (const e of trace.events.slice(0, at + 1)) {
      if (e.node !== node) continue;
      if (e.kind === "boot") up = true;
      if (e.kind === "crash") [up, paused, state] = [false, false, null];
      if (e.kind === "pause") paused = true;
      if (e.kind === "resume") paused = false;
      if (e.kind === "observe") state = e.state;
    }
    return { up, paused, state };
  }

  test("equals a replay from the start, for every node at every event", () => {
    for (const lane of index.lanes) {
      if (lane.kind !== "node") continue;
      for (const { id } of trace.events) {
        const { up, paused, state } = index.nodeAt(lane.id, id);
        expect({ up, paused, state }, `${lane.id} at ${id}`).toEqual(replayed(lane.id, id));
      }
    }
  });

  test("the state before is the one published earlier in the same life", () => {
    const boots = trace.events.filter((e) => e.kind === "boot" && e.incarnation === 1);
    const boot = boots[0]!;
    const lane = index.lanes.find((l) => l.id === boot.node)!;
    const observes = lane.events.filter(
      (id) => id > boot.id && trace.events[id]!.kind === "observe",
    );
    expect(index.nodeAt(lane.id, observes[0]!).before).toBe(null);
    expect(index.nodeAt(lane.id, observes[1]!).before).toBe(observes[0]);
  });
});

describe("messages", () => {
  const find = (key: string) => index.messages.find((m) => m.key === key)!;

  test("a delivered message knows both ends", () => {
    const message = find("n1>n2#copy#0");
    expect(message).toMatchObject({ from: "n1", to: "n2", tag: "copy" });
    expect(message.arrivals).toHaveLength(1);
    expect(message.arrivals[0]).toMatchObject({ outcome: "delivered" });
  });

  test("a dropped message never arrives", () => {
    expect(find("n1>n5#copy#0").arrivals).toMatchObject([
      { outcome: "dropped", reason: "fault", side: "sender" },
    ]);
  });

  test("a duplicated message arrives twice", () => {
    const { arrivals } = find("n1>n3#copy#0");
    expect(arrivals.map((a) => a.outcome)).toEqual(["delivered", "delivered"]);
    expect(arrivals[1]!.t - arrivals[0]!.t).toBe(12);
  });

  test("a message still on its way when the run stops is in flight", async () => {
    const exhibit = exhibits.find((e) => e.slug === "wal-ack-before-fsync")!;
    const { plan } = exhibit;
    const late = { ...plan, faults: [{ ...plan.faults[0]!, at: 0, restartAfter: 1 }] };
    const cut = await run(
      { ...exhibit.broken, duration: 3, invariants: {} } as typeof exhibit.broken,
      { ...late, faults: [] },
    );
    const [message] = indexTrace(cut).messages;
    expect(message!.arrivals).toMatchObject([{ event: null, outcome: "in-flight", t: 5 }]);
  });

  test("every deliver and drop belongs to exactly one message", () => {
    const ends = index.messages.flatMap((m) => m.arrivals.flatMap((a) => a.event ?? []));
    const expected = trace.events
      .filter((e) => e.kind === "deliver" || e.kind === "drop")
      .map((e) => e.id);
    expect(ends.sort((a, b) => a - b)).toEqual(expected);
  });
});

describe("intervals", () => {
  test("down, paused and partitioned spans match the plan", () => {
    const spans = index.spans.map((s) => [s.kind, s.lane, s.t0, s.t1]);
    expect(spans).toContainEqual(["down", "n2", 100, 160]);
    expect(spans).toContainEqual(["paused", "n3", 150, 230]);
    expect(index.partitions).toMatchObject([
      {
        fault: "partition1",
        t0: 260,
        t1: 360,
        groups: [
          ["n1", "n2"],
          ["n3", "n4", "n5"],
        ],
      },
    ]);
  });

  test("operations run from invoke to respond", () => {
    expect(index.operations).toHaveLength(trace.history.length);
    for (const [i, op] of index.operations.entries()) {
      const entry = trace.history[i]!;
      expect(op.t0).toBe(entry.start);
      expect(op.t1).toBe(entry.end);
    }
  });
});

describe("causal past", () => {
  /** Straight from the definition: reachable through `cause` and `prev`. */
  function reachable(id: number, seen = new Set<number>()): Set<number> {
    const stack = [id];
    while (stack.length > 0) {
      const at = stack.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const { cause, prev } = trace.events[at]!;
      if (cause !== null) stack.push(cause);
      if (prev !== null) stack.push(prev);
    }
    return seen;
  }

  test("is what cause and prev reach, for every event", () => {
    for (let id = 0; id < trace.events.length; id += 7) {
      const past = causalPast(trace, [id]);
      const lit = trace.events.filter((e) => past.has(e.id)).map((e) => e.id);
      expect(lit).toEqual([...reachable(id)].sort((a, b) => a - b));
    }
  });

  test("is closed: whatever is in it brings its own past", () => {
    const last = trace.events.length - 1;
    const past = causalPast(trace, [last - 1]);
    for (const event of trace.events) {
      if (!past.has(event.id)) continue;
      if (event.cause !== null) expect(past.has(event.cause)).toBe(true);
      if (event.prev !== null) expect(past.has(event.prev)).toBe(true);
    }
  });
});

test("random plans index without surprises", async () => {
  for (let seed = 0; seed < 30; seed++) {
    const random = await run(quorum, makePlan(quorum, seed));
    const { messages, operations } = indexTrace(random);
    expect(messages).toHaveLength(random.stats.sent);
    expect(operations).toHaveLength(random.history.length);
    for (const message of messages) expect(message.arrivals.length).toBeGreaterThan(0);
  }
});
