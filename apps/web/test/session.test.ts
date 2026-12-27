import { editPlan, run, type Trace } from "badluck";
import * as fc from "fast-check";
import { beforeAll, describe, expect, test } from "vitest";
import { addFault } from "../src/model/edits.ts";
import {
  type Action,
  openSession,
  recordingOf,
  reduce,
  type Session,
  widthOf,
} from "../src/model/session.ts";
import { allFaults, quorum } from "./fixtures/quorum.ts";

let trace: Trace;
let other: Trace;
beforeAll(async () => {
  trace = await run(quorum, allFaults);
  const edit = addFault(allFaults, { kind: "drop", message: "n1>n2#copy#5" });
  other = await run(quorum, editPlan(allFaults, [edit]));
});

const by = fc.constantFrom(1 as const, -1 as const);
const side = fc.constantFrom("original" as const, "branch" as const);
const action = (): fc.Arbitrary<Action> =>
  fc.oneof(
    fc.record({
      type: fc.constant("goto" as const),
      event: fc.integer({ min: -9, max: 99999 }),
      side,
    }),
    fc.record({ type: fc.constant("step" as const), by: fc.integer({ min: -50, max: 50 }) }),
    fc.record({ type: fc.constant("step-in-lane" as const), by }),
    fc.record({ type: fc.constant("change-lane" as const), by }),
    fc.constant({ type: "cause" as const }),
    fc.record({ type: fc.constant("past" as const), on: fc.boolean() }),
    fc.record({
      type: fc.constant("mode" as const),
      mode: fc.constantFrom("even" as const, "true" as const),
    }),
    fc.record({
      type: fc.constant("view" as const),
      view: fc.record({
        from: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
        span: fc.double({ min: 0, max: 1e4, noNaN: true }),
      }),
    }),
    fc.constant({ type: "fit" as const }),
    fc.record({ type: fc.constant("activate" as const), side }),
  );

function check(session: Session) {
  for (const which of ["original", "branch"] as const) {
    if (which === "branch" && session.branch === null) continue;
    const { events } = recordingOf(session, which).trace;
    expect(events[session.cursor[which]]).toBeDefined();
  }
  const { from, span } = session.view;
  expect(from).toBeGreaterThanOrEqual(0);
  expect(from + span).toBeLessThanOrEqual(widthOf(session) + 1e-6);
}

describe("whatever one does", () => {
  test("the cursor stays within the trace and the view within the diagram", async () => {
    await fc.assert(
      fc.property(fc.array(action(), { maxLength: 40 }), fc.nat(40), (actions, when) => {
        let session = openSession(trace);
        for (const [i, next] of actions.entries()) {
          if (i === when) session = reduce(session, { type: "branch", trace: other, edits: [] });
          session = reduce(session, next);
          check(session);
        }
      }),
      { numRuns: 500 },
    );
  });

  test("closing a what-if restores exactly what was there before", async () => {
    await fc.assert(
      fc.property(
        fc.array(action(), { maxLength: 15 }),
        fc.array(action(), { maxLength: 15 }),
        fc.boolean(),
        (before, during, twice) => {
          const start = before.reduce(reduce, openSession(trace));
          let session = reduce(start, { type: "branch", trace: other, edits: [] });
          session = during.reduce(reduce, session);
          if (twice) session = reduce(session, { type: "branch", trace, edits: [] });
          expect(reduce(session, { type: "close-branch" })).toEqual(start);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("two traces side by side", () => {
  test("cursors agree up to the split and show the same moment after it", () => {
    let session = reduce(openSession(trace), { type: "branch", trace: other, edits: [] });
    const { divergence } = session.branch!;
    expect(divergence).toBeGreaterThan(0);
    expect(session.cursor.branch).toBe(divergence);
    session = reduce(session, { type: "goto", event: divergence! - 5 });
    expect(session.cursor.original).toBe(session.cursor.branch);
    session = reduce(session, { type: "goto", event: other.events.length - 1 });
    const t = other.events.at(-1)!.t;
    const { original } = session.cursor;
    expect(trace.events[original]!.t).toBeLessThanOrEqual(t);
    expect(trace.events[original + 1]?.t ?? Number.POSITIVE_INFINITY).toBeGreaterThan(t);
  });
});

test("at the split itself, the original waits at the last moment before it", async () => {
  // A crash in a silence: the original has nothing at that time.
  const gap = trace.events.findIndex(
    ({ t }, i) => i > 100 && (trace.events[i + 1]?.t ?? 0) - t > 0.5 && t < 900,
  );
  const at = trace.events[gap]!.t + 0.25;
  const edit = addFault(allFaults, {
    kind: "crash",
    node: "n3",
    at,
    restartAfter: 20,
    disk: "lose-unsynced",
  });
  const crashed = await run(quorum, editPlan(allFaults, [edit]));
  const session = reduce(openSession(trace), { type: "branch", trace: crashed, edits: [] });
  expect(crashed.events[session.cursor.branch]).toMatchObject({ kind: "crash", t: at });
  expect(session.cursor.original).toBe(gap);
});

test("moving by lane stays in the lane, changing lane changes it", () => {
  let session = reduce(openSession(trace), { type: "goto", event: 200 });
  const lane = trace.events[200]!.node;
  session = reduce(session, { type: "step-in-lane", by: -1 });
  expect(trace.events[session.cursor.original]!.node).toBe(lane);
  expect(session.cursor.original).toBeLessThan(200);
  const down = reduce(session, { type: "change-lane", by: 1 });
  const up = reduce(session, { type: "change-lane", by: -1 });
  for (const moved of [down, up]) {
    if (moved !== session) expect(trace.events[moved.cursor.original]!.node).not.toBe(lane);
  }
  expect(down === session && up === session).toBe(false);
});
