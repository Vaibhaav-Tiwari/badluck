import type { Trace } from "badluck";
import { lastAtMost } from "./trace-index.ts";

/**
 * `even`: every event gets room, and long silences are compressed. Best for reading.
 * `true`: distance is time. Best for seeing latencies in proportion.
 */
export type ScaleMode = "even" | "true";

/** Maps events and times to a horizontal position in units of its own, before zooming. */
export interface Scale {
  mode: ScaleMode;
  width: number;
  ofEvent(id: number): number;
  ofTime(t: number): number;
  /** The last event at or before a position; the first event if there is none. */
  eventAt(x: number): number;
}

const PAD = 1;

/**
 * Both scales look only backwards, so two traces that begin the same way are drawn the same way up
 * to the point where they part.
 */
export function makeScale(trace: Trace, mode: ScaleMode): Scale {
  const { events } = trace;
  const xs = new Float64Array(events.length);
  const ts = new Float64Array(events.length);
  let x = PAD;
  let before = 0;
  for (const { id, t } of events) {
    ts[id] = t;
    if (mode === "true") {
      x = PAD + t;
    } else if (id > 0) {
      const gap = t - before;
      x += gap === 0 ? 0.45 : 1 + 0.55 * Math.log2(1 + gap);
    }
    xs[id] = x;
    before = t;
  }
  const last = events.length - 1;
  const width = (xs[last] ?? 0) + PAD;

  return {
    mode,
    width: mode === "true" ? width + width * 0.02 : width,
    ofEvent: (id) => xs[Math.max(0, Math.min(last, id))] ?? 0,
    ofTime(t) {
      if (last < 0) return 0;
      const i = lastAtMost(ts, t);
      if (i < 0) return xs[0]!;
      if (i >= last)
        return xs[last]! + (mode === "true" ? t - ts[last]! : Math.min(1, t - ts[last]!));
      const share = (t - ts[i]!) / (ts[i + 1]! - ts[i]!);
      return xs[i]! + share * (xs[i + 1]! - xs[i]!);
    },
    eventAt: (position) => Math.max(0, lastAtMost(xs, position + 1e-9)),
  };
}
