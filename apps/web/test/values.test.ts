import { editPlan, type Fault, type Json, makePlan, type Plan, run, type Trace } from "badluck";
import * as fc from "fast-check";
import { beforeAll, describe, expect, test } from "vitest";
import {
  brief,
  describeEvent,
  describeFault,
  describeKey,
  describeOutcome,
  formatTime,
  noCheckFailed,
  unanswered,
} from "../src/model/describe.ts";
import { firstDivergence } from "../src/model/divergence.ts";
import { addFault, hasHealed, justAfter } from "../src/model/edits.ts";
import { type DiffRow, diffJson } from "../src/model/json-diff.ts";
import { BadInput, LIMITS, parseCase, parseJson, parseTrace } from "../src/model/parse.ts";
import { decodeShare, encodeShare, LINK_LIMITS, type Shared } from "../src/model/share.ts";
import { indexTrace } from "../src/model/trace-index.ts";
import { allFaults, quorum } from "./fixtures/quorum.ts";

let trace: Trace;
beforeAll(async () => {
  trace = await run(quorum, allFaults);
});
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
// Through JSON, because that is where states come from: no -0 and no undefined.
const json = () => fc.jsonValue({ maxDepth: 4 }).map((value) => copy(value) as Json);

describe("values in a sentence", () => {
  test.each<[Json, string]>([
    [{ role: "lock", lease: 2, holder: null }, "role: lock, lease: 2, holder: null"],
    [{ jobs: { 1: "holds lease 1" }, queue: [] }, "jobs: {1: holds lease 1}, queue: []"],
    [["a", { b: true }], "[a, {b: true}]"],
    // Quotes stay where the text could be read as something else.
    [
      { a: "1", b: "null", c: "", d: "x, y: 2", e: " z" },
      'a: "1", b: "null", c: "", d: "x, y: 2", e: " z"',
    ],
    [{}, "{}"],
    [null, "null"],
  ])("%j", (value, text) => {
    expect(brief(value)).toBe(text);
  });
  test("different simple values never look the same", () => {
    const simple = fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null));
    fc.assert(
      fc.property(simple, simple, (a, b) => {
        fc.pre(a !== b);
        expect(brief(a, 1000)).not.toBe(brief(b, 1000));
      }),
    );
  });
  test("long ones are cut", () => {
    expect(brief({ log: "x".repeat(100) }, 20)).toHaveLength(20);
  });
});

describe("a run in which no check failed", () => {
  const ok = {
    client: "alice",
    input: null,
    start: 0,
    status: "ok",
    end: 1,
    output: null,
  } as const;
  const open = {
    client: "bob",
    input: null,
    start: 0,
    status: "unknown",
    end: null,
    reason: "",
  } as const;
  const ended = (...history: Trace["history"]) => ({ ...trace, violation: null, history });
  test("says who got no answer", () => {
    expect(noCheckFailed(ended({ ...ok, op: "op1" }))).toBe("no check failed");
    expect(noCheckFailed(ended({ ...ok, op: "op1" }, { ...open, op: "op2" }))).toBe(
      "no check failed, but bob's op2 got no answer",
    );
    const many = ["op1", "op2", "op3", "op4"].map((op) => ({ ...open, op }));
    expect(unanswered(ended(...many, { ...ok, op: "op5" }))).toBe("4 of 5 requests got no answer.");
  });
});

describe("state diff", () => {
  /** Reads a value back from the rows, seen from one side. */
  function read(rows: DiffRow[], side: "before" | "after"): Json | undefined {
    let i = 0;
    const visible = rows.filter((row) => row.change !== (side === "after" ? "removed" : "added"));
    const next = (): Json => {
      const row = visible[i++]!;
      if (row.bracket === "[") {
        const list: Json[] = [];
        while (visible[i]!.bracket !== "]") list.push(next());
        i++;
        return list;
      }
      if (row.bracket === "{") {
        const entries: [string, Json][] = [];
        while (visible[i]!.bracket !== "}") entries.push([String(visible[i]!.key), next()]);
        i++;
        return Object.fromEntries(entries);
      }
      return side === "before" && row.change === "changed" ? row.was : row.value;
    };
    return visible.length === 0 ? undefined : next();
  }

  test("shows exactly the new value, and exactly the old one", async () => {
    await fc.assert(
      fc.property(json(), json(), (before, after) => {
        const rows = diffJson(before, after);
        expect(read(rows, "after")).toEqual(after);
        expect(read(rows, "before")).toEqual(before);
      }),
      { numRuns: 1000 },
    );
  });

  test("marks nothing when nothing changed", async () => {
    await fc.assert(
      fc.property(json(), (value) => {
        expect(diffJson(value, copy(value)).every((row) => row.change === "same")).toBe(true);
      }),
    );
  });

  test("small values stay on one line, unless something changed inside", () => {
    const [a, b] = [{ log: [{ term: 1 }, { term: 1 }] }, { log: [{ term: 1 }, { term: 2 }] }];
    expect(diffJson(a, a)).toHaveLength(3);
    expect(diffJson(a, b).filter((row) => row.change !== "same")).toMatchObject([
      { key: "term", change: "changed", value: 2, was: 1 },
    ]);
  });

  test("appending to a list marks one line", () => {
    const rows = diffJson({ entries: ["a", "b"] }, { entries: ["a", "b", "c"] });
    expect(rows.filter((r) => r.change !== "same")).toMatchObject([
      { change: "added", value: "c" },
    ]);
  });

  test("removing the first of a list marks one line", () => {
    const rows = diffJson(["a", "b", "c"], ["b", "c"]);
    expect(rows.filter((r) => r.change !== "same")).toMatchObject([
      { change: "removed", value: "a" },
    ]);
  });
});

describe("divergence", () => {
  test("a trace does not part from itself", () => {
    expect(firstDivergence(trace, copy(trace))).toBe(null);
  });

  test("everything before is equal and the event itself is not", async () => {
    const send = trace.events.find((e) => e.kind === "send" && e.key === "n1>n2#copy#4")!;
    const edit = addFault(trace.plan, { kind: "drop", message: "n1>n2#copy#4" });
    const other = await run(quorum, editPlan(trace.plan, [edit]));
    const at = firstDivergence(trace, other)!;
    expect(at).toBe(send.id);
    expect(other.events.slice(0, at)).toEqual(trace.events.slice(0, at));
    expect(other.events[at]).not.toEqual(trace.events[at]);
  });
});

describe("plan edits", () => {
  test("adding then removing gives back the plan", () => {
    const add = addFault(allFaults, { kind: "drop", message: "a>b#c#0" });
    if (add.kind !== "add-fault") throw new Error("wrong kind");
    const plan = editPlan(allFaults, [add, { kind: "remove-fault", id: add.fault.id }]);
    expect(plan).toEqual(allFaults);
  });

  test("a second what-if gets an id of its own", () => {
    const first = addFault(allFaults, { kind: "drop", message: "a>b#c#0" });
    const plan = editPlan(allFaults, [first]);
    const ids = editPlan(plan, [addFault(plan, { kind: "drop", message: "a>b#c#1" })]).faults;
    expect(new Set(ids.map((f) => f.id)).size).toBe(ids.length);
  });

  test("a crash after an event leaves everything up to that event alone", async () => {
    const event = trace.events.find((e) => e.node === "n5" && e.kind === "deliver")!;
    const fault = { kind: "crash", node: "n5", restartAfter: 5, disk: "keep" } as const;
    const at = justAfter(trace, event.id);
    const other = await run(quorum, editPlan(trace.plan, [addFault(trace.plan, { ...fault, at })]));
    expect(firstDivergence(trace, other)).toBeGreaterThan(event.id);
    expect(other.events.some((e) => e.kind === "crash" && e.node === "n5")).toBe(true);
  });

  test("knows when the world has healed", () => {
    const heal = trace.events.find((e) => e.kind === "heal")!;
    expect(hasHealed(trace, heal.id - 1)).toBe(false);
    expect(hasHealed(trace, heal.id)).toBe(true);
  });
});

describe("words", () => {
  test("every event of a busy trace has a description", () => {
    for (const event of trace.events) {
      const text = describeEvent(trace, event);
      expect(text).not.toMatch(/undefined|null ms|NaN|\[object/);
    }
  });
  test("faults and keys read as sentences", () => {
    expect(allFaults.faults.map(describeFault)).toEqual([
      "n2: power fails at 100 ms, back after 60 ms",
      "n3: freezes at 150 ms for 80 ms",
      "network splits into n1, n2 and n3, n4, n5 at 260 ms for 100 ms",
      "n4: clock jumps back by 40 ms at 300 ms",
      "copy from n1 to n5 is lost",
      "copy from n1 to n4 is 30 ms late",
      "copy from n1 to n3 arrives twice, 12 ms apart",
    ]);
    expect(describeKey("alice/op3/1>db#a#b#11")).toBe("12th a#b from alice (op3) to db");
    expect(describeKey("db>alice/op3/2#ok#0")).toBe("ok from db to alice (op3, request 2)");
    const slow: Fault = { id: "c", kind: "clock", node: "n1", at: 1, jump: 0, drift: -0.05 };
    expect(describeFault(slow)).toBe("n1: clock starts to run 5% slow at 1 ms");
    expect(describeKey("nonsense")).toBe("message nonsense");
    expect(formatTime(5.1000000001)).toBe("5.1 ms");
  });
  test("the network is not whole while another cut remains", async () => {
    const cut = (id: string, at: number, duration: number): Fault => {
      return { id, kind: "partition", at, duration, groups: [["n1"], ["n2"]] };
    };
    const plan: Plan = { ...allFaults, ops: [], faults: [cut("p", 10, 50), cut("q", 20, 100)] };
    const overlapping = await run(quorum, plan);
    const ends = overlapping.events.filter((e) => e.kind === "partition-end");
    expect(ends.map((event) => describeEvent(overlapping, event))).toEqual([
      "one cut in the network is mended, but not the only one",
      "the network is whole again",
    ]);
  });
  test("a message that finds its receiver frozen waits, and is not on its way", async () => {
    const pinger = {
      ...quorum,
      nodes: {
        a: (env: { send(to: string, msg: Json): void }) => env.send("b", { type: "hi" }),
        b: () => {},
      },
      invariants: { early: ({ t }: { t: number }) => t < 30 || "stop" },
      model: undefined,
      eventually: undefined,
    } as unknown as typeof quorum;
    const outcome = async (fault: Fault) => {
      const op = { id: "op1", client: "c", at: 30, input: null };
      const stopped = await run(pinger, { ...allFaults, ops: [op], faults: [fault] } as Plan);
      return describeOutcome(stopped, indexTrace(stopped).messages[0]!);
    };
    expect(await outcome({ id: "p", kind: "pause", node: "b", at: 1, duration: 50 })).toBe(
      "waits for b to wake up",
    );
    expect(await outcome({ id: "d", kind: "delay", message: "a>b#hi#0", by: 1000 })).toBe(
      "is still on its way at the end",
    );
  });
});

describe("untrusted input", () => {
  test("accepts what the engine writes", async () => {
    expect(parseTrace(copy(trace))).toEqual(copy(trace));
    for (let seed = 0; seed < 10; seed++) {
      const random = copy(await run(quorum, makePlan(quorum, seed)));
      expect(parseTrace(random)).toEqual(random);
    }
  });

  test("reads a trace, a plan with a name, and both together", () => {
    const { scenario, plan } = trace;
    expect(parseCase(JSON.stringify(trace)).trace).toEqual(copy(trace));
    expect(parseCase(JSON.stringify({ scenario, plan }))).toEqual({ scenario, plan, trace: null });
    expect(parseCase(JSON.stringify({ scenario, trace })).plan).toEqual(plan);
    // As the command line writes it.
    const saved = { format: "badluck-case", version: 1, source: { file: "a.ts" }, shrunk: null };
    expect(parseCase(JSON.stringify({ ...saved, trace })).trace).toEqual(copy(trace));
  });

  test("whatever is changed in a trace, it is refused or still safe to index", async () => {
    const { indexTrace } = await import("../src/model/trace-index.ts");
    const small = copy({ ...trace, events: trace.events.slice(0, 60), violation: null });
    await fc.assert(
      fc.property(
        fc.nat(59),
        fc.constantFrom(
          "id",
          "t",
          "node",
          "cause",
          "prev",
          "kind",
          "key",
          "to",
          "latency",
          "state",
        ),
        json(),
        (at, field, value) => {
          const events = small.events.map((e, i) => (i === at ? { ...e, [field]: value } : e));
          let parsed: Trace;
          try {
            parsed = parseTrace({ ...small, events });
          } catch (error) {
            expect(error).toBeInstanceOf(BadInput);
            return;
          }
          const index = indexTrace(parsed);
          for (const event of parsed.events) describeEvent(parsed, event);
          for (const lane of index.lanes) index.nodeAt(lane.id, 59);
        },
      ),
      { numRuns: 2000 },
    );
  });

  test("refuses nonsense with a reason", () => {
    expect(() => parseJson("{")).toThrow("not JSON");
    expect(() => parseJson(`${"[".repeat(2000)}${"]".repeat(2000)}`)).toThrow("nested too deeply");
    expect(() => parseJson(`"${"x".repeat(50)}"`, 20)).toThrow("too large");
    expect(() => parseCase("[]")).toThrow("not a badluck case");
    expect(() => parseTrace({ ...trace, events: [] })).toThrow("no events");
    const loop = copy(trace.events);
    Object.assign(loop[3]!, { cause: 3 });
    expect(() => parseTrace({ ...trace, events: loop })).toThrow("event 3 is malformed");
    expect(LIMITS.events).toBe(200_000);
  });
});

describe("share links", () => {
  const plan: Plan = allFaults;
  const shared: Shared = {
    exhibit: "wal-ack-before-fsync",
    variant: "broken",
    plan,
    files: { "broken.ts": "export const ledger = () => {}; // ünïcödé ✓" },
  };

  test("come back as they were, and fit a fragment", async () => {
    const text = await encodeShare(shared);
    expect(text).toMatch(/^[\w-]+$/);
    expect(await decodeShare(text)).toEqual(shared);
  });

  test("any code survives the trip", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ unit: "grapheme", maxLength: 3000 }), async (code) => {
        const files = { "fixed.ts": code };
        const back = await decodeShare(await encodeShare({ ...shared, files }));
        expect(back.files).toEqual(files);
      }),
      { numRuns: 100 },
    );
  });

  async function pack(text: string): Promise<string> {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return Buffer.from(await new Response(stream).arrayBuffer()).toString("base64url");
  }

  test("a small link that unpacks to something huge is refused", async () => {
    const bomb = await pack(" ".repeat(150_000_000));
    expect(bomb.length).toBeLessThan(LINK_LIMITS.encoded);
    await expect(decodeShare(bomb)).rejects.toThrow("unpacks to more");
  });

  test("damaged and foreign links are refused with a reason", async () => {
    const good = await encodeShare(shared);
    for (const bad of [
      good.slice(0, good.length / 2),
      "!!!",
      "",
      "AAAA",
      await pack("{}"),
      await pack("null"),
      await pack(JSON.stringify({ v: 1, ...shared, exhibit: "../../x" })),
      await pack(JSON.stringify({ v: 1, ...shared, files: { "../x.ts": "" } })),
      await pack(JSON.stringify({ v: 1, ...shared, files: { "a.ts": 5 } })),
      await pack(JSON.stringify({ v: 1, ...shared, plan: { version: 1 } })),
    ]) {
      await expect(decodeShare(bad)).rejects.toBeInstanceOf(BadInput);
    }
    await expect(decodeShare("A".repeat(LINK_LIMITS.encoded + 1))).rejects.toThrow("too long");
  });
});
