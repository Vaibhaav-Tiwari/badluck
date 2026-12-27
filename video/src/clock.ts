import type { Trace } from "badluck";
import { BEAT } from "./config.ts";

/** Maps simulated milliseconds to seconds of film and back. Both directions only ever go up. */
export interface Clock {
  film(sim: number): number;
  sim(film: number): number;
}

type Point = readonly [sim: number, film: number];

const GRID = BEAT / 4;

/**
 * A clock through the given points, in milliseconds and beats. All events in between are moved to
 * the nearest quarter of a beat: what you see land is what you hear.
 */
export function clockThrough(trace: Trace, anchors: readonly Point[]): Clock {
  const rough = through(anchors.map(([sim, beat]) => [sim, beat * BEAT]));
  const points: Point[] = [];
  for (const { t } of trace.events) {
    const previous = points.at(-1);
    if (previous !== undefined && t <= previous[0]) continue;
    const snapped = Math.round(rough.film(t) / GRID) * GRID;
    // Two events may share a sixteenth. A sliver keeps their order.
    points.push([t, Math.max(snapped, (previous?.[1] ?? Number.NEGATIVE_INFINITY) + 0.012)]);
  }
  // A run that broke stops at once. What was in the air then still comes down.
  const [end, film] = points.at(-1)!;
  points.push([end + 40, film + 2 * BEAT]);
  return through(points);
}

/** A steady clock from `start` beats on. */
export const steady = (trace: Trace, start: number, msPerBeat: number, from = 0): Clock =>
  clockThrough(trace, [
    [from, start],
    [from + msPerBeat, start + 1],
  ]);

function through(points: readonly Point[]): Clock {
  const convert = (x: number, a: 0 | 1, b: 0 | 1) => {
    let i = 1;
    while (i < points.length - 1 && points[i]![a] < x) i++;
    const p = points[i - 1]!;
    const q = points[i] ?? p;
    const span = q[a] - p[a];
    return span === 0 ? p[b] : p[b] + ((x - p[a]) / span) * (q[b] - p[b]);
  };
  return { film: (sim) => convert(sim, 0, 1), sim: (film) => convert(film, 1, 0) };
}
