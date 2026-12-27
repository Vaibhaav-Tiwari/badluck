import type { Trace } from "badluck";

/**
 * Position of the first event that is not the same in both traces, or `null` if all are. If one
 * trace merely goes on for longer, that is where the shorter one ends.
 */
export function firstDivergence(a: Trace, b: Trace): number | null {
  const shorter = Math.min(a.events.length, b.events.length);
  for (let i = 0; i < shorter; i++) {
    if (JSON.stringify(a.events[i]) !== JSON.stringify(b.events[i])) return i;
  }
  return a.events.length === b.events.length ? null : shorter;
}
