import { makePlan, run, type Trace } from "badluck";
import { beforeAll, describe, expect, test } from "vitest";
import { causalPast } from "../src/model/causality.ts";
import { makeScale, type ScaleMode } from "../src/model/scale.ts";
import { buildScene, hitTest } from "../src/model/scene.ts";
import { indexTrace } from "../src/model/trace-index.ts";
import { clampView, MIN_SPAN, reveal, zoomView } from "../src/model/view.ts";
import { allFaults, quorum } from "./fixtures/quorum.ts";

let trace: Trace;
let huge: Trace;
beforeAll(async () => {
  trace = await run(quorum, allFaults);
  const plan = makePlan(quorum, 3);
  const ops = Array.from({ length: 400 }, (_, i) => ({ ...plan.ops[0]!, id: `op${i}`, at: i * 2 }));
  huge = await run(quorum, { ...plan, ops });
});

const scene = (of: Trace, mode: ScaleMode, width: number, past = false) => {
  const index = indexTrace(of);
  const scale = makeScale(of, mode);
  const view = { from: 0, span: scale.width };
  const lit = past ? causalPast(of, [of.events.length - 1]) : null;
  return {
    index,
    scale,
    scene: buildScene(index, scale, { width, laneHeight: 60, view, past: lit }),
  };
};

describe.each(["even", "true"] as const)("%s scale", (mode) => {
  test("never goes backwards, and finds the event it placed", () => {
    const scale = makeScale(trace, mode);
    let before = -1;
    for (const { id, t } of trace.events) {
      const x = scale.ofEvent(id);
      expect(x).toBeGreaterThanOrEqual(before);
      before = x;
      expect(scale.ofEvent(scale.eventAt(x))).toBe(x);
      expect(trace.events[scale.eventAt(scale.ofTime(t))]!.t).toBe(t);
    }
    expect(scale.width).toBeGreaterThan(before);
  });

  test("draws the same beginning in the same place", async () => {
    const other = await run(quorum, {
      ...allFaults,
      faults: [...allFaults.faults, { id: "x", kind: "drop", message: "n1>n2#copy#6" }],
    });
    const [a, b] = [makeScale(trace, mode), makeScale(other, mode)];
    for (let id = 0; id < trace.events.length; id++) {
      if (JSON.stringify(trace.events[id]) !== JSON.stringify(other.events[id])) return;
      expect(a.ofEvent(id)).toBe(b.ofEvent(id));
    }
    expect.unreachable("the traces should part");
  });
});

test("on the even scale, every event has a place of its own", () => {
  const scale = makeScale(huge, "even");
  for (const { id } of huge.events) expect(scale.eventAt(scale.ofEvent(id))).toBe(id);
});

describe("level of detail", () => {
  test("the fixture is as large as the design asks for", () => {
    expect(huge.events.length).toBeGreaterThan(5000);
  });

  test("the amount to draw depends on the width, not on the number of events", () => {
    const { scene: s, index } = scene(huge, "even", 1200);
    const perLane = 1200 / 6 + 10;
    expect(s.glyphs.length).toBeLessThan(perLane * index.lanes.length);
    expect(s.lines.length).toBeLessThan(6000);
  });

  test("every event is accounted for, alone or in a group", () => {
    const { scene: s } = scene(huge, "even", 1200);
    const drawn = s.glyphs.reduce((sum, glyph) => sum + glyph.count, 0);
    expect(drawn).toBe(huge.events.filter((e) => e.node !== null).length);
  });

  test("a crash is never merged away", async () => {
    const { ops } = huge.plan;
    const crashed = await run(quorum, { ...allFaults, ops });
    for (const width of [320, 1200]) {
      const { scene: s } = scene(crashed, "even", width);
      for (const kind of ["crash", "pause", "clock"] as const) {
        const expected = crashed.events.filter((e) => e.kind === kind).map((e) => e.id);
        const drawn = s.glyphs.filter((g) => g.shape === kind).map((g) => g.event);
        expect(drawn).toEqual(expected);
      }
    }
  });

  test("zoomed in, every event has its own mark", () => {
    const index = indexTrace(huge);
    const scale = makeScale(huge, "even");
    const view = { from: scale.ofEvent(500), span: 12 };
    const s = buildScene(index, scale, { width: 1200, laneHeight: 60, view, past: null });
    expect(s.glyphs.every((glyph) => glyph.count === 1)).toBe(true);
    expect(s.glyphs.length).toBeGreaterThan(8);
  });

  test("with the past lit, exactly the glyphs of the past are lit when none are merged", () => {
    const small = { ...trace, events: trace.events.slice(0, 80) };
    const past = causalPast(small, [79]);
    const index = indexTrace(small);
    const scale = makeScale(small, "even");
    const view = { from: 0, span: scale.width };
    const s = buildScene(index, scale, { width: 6000, laneHeight: 60, view, past });
    for (const glyph of s.glyphs) {
      expect(glyph.count).toBe(1);
      expect(glyph.lit).toBe(past.has(glyph.event));
    }
    expect(s.lines.some((line) => !line.lit)).toBe(true);
  });
});

describe("what is drawn", () => {
  test("interruptions are where they happened", () => {
    const { scene: s, scale, index } = scene(trace, "even", 1000);
    const crash = trace.events.find((e) => e.kind === "crash")!;
    const down = s.spans.find((span) => span.kind === "down")!;
    expect(down.x1).toBeCloseTo((scale.ofEvent(crash.id) / scale.width) * 1000);
    expect(s.tears).toHaveLength(1);
    // n1 n2 | n3 n4 n5: one cut, between the lanes of n2 and n3.
    const y = (id: string) => s.lanes[index.laneIndex.get(id)!]!.y;
    expect(s.tears[0]!.between).toEqual([(y("n2") + y("n3")) / 2]);
  });

  test("messages slant from sender to receiver", () => {
    const { scene: s, index } = scene(trace, "even", 3000);
    for (const line of s.lines) {
      const message = index.messages[line.message]!;
      const from = s.lanes[index.laneIndex.get(message.from)!]!.y;
      expect(line.y1).toBe(from);
      expect(line.x2).toBeGreaterThanOrEqual(line.x1);
    }
    const lost = s.lines.find((l) => index.messages[l.message]!.key === "n1>n5#copy#0")!;
    expect(lost).toMatchObject({ outcome: "dropped", trouble: true });
  });

  test("labels do not touch", () => {
    const { scene: s } = scene(trace, "even", 1400);
    expect(s.lines.some((line) => line.label !== null)).toBe(true);
    for (const [i, tick] of s.ticks.entries()) {
      if (i > 0) expect(tick.x - s.ticks[i - 1]!.x).toBeGreaterThanOrEqual(64);
    }
  });

  test("clicking a mark finds its event, clicking a line its message", () => {
    const { scene: s, index } = scene(trace, "even", 4000);
    const glyph = s.glyphs.find((g) => g.shape === "crash")!;
    expect(hitTest(s, index, glyph.x + 1, glyph.y - 2)).toBe(glyph.event);
    const line = s.lines.find(
      // Between neighbours: elsewhere the middle is on another lane, whose marks come first.
      (l) => l.outcome === "delivered" && l.x2 - l.x1 > 60 && Math.abs(l.y2 - l.y1) === 60,
    )!;
    const [x, y] = [(line.x1 + line.x2) / 2, (line.y1 + line.y2) / 2];
    const hit = hitTest(s, index, x, y)!;
    expect(trace.events[hit]!.kind).toBe("send");
    expect(hitTest(s, index, -500, -500)).toBe(null);
  });
});

test("a view stays inside, whatever is done to it", () => {
  let view = { from: 0, span: 100 };
  let seed = 1;
  for (let i = 0; i < 2000; i++) {
    seed = (seed * 48271) % 2147483647;
    const r = seed / 2147483647;
    if (i % 3 === 0) view = zoomView(view, 0.3 + r * 3, r, 100);
    else if (i % 3 === 1) view = clampView({ ...view, from: view.from + (r - 0.5) * 90 }, 100);
    else {
      view = reveal(view, r * 100, 100);
      expect(r * 100).toBeGreaterThanOrEqual(view.from - 1e-9);
      expect(r * 100).toBeLessThanOrEqual(view.from + view.span + 1e-9);
    }
    expect(view.from).toBeGreaterThanOrEqual(0);
    expect(view.from + view.span).toBeLessThanOrEqual(100 + 1e-9);
    expect(view.span).toBeGreaterThanOrEqual(MIN_SPAN - 1e-9);
  }
});
