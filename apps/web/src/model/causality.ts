import type { Trace } from "badluck";

/** Everything that could have influenced the given events, and the events themselves. */
export interface Past {
  has(event: number): boolean;
  readonly size: number;
}

/**
 * Follows `cause` and `prev` backwards. Both always point to earlier events, so one sweep from the
 * end is enough.
 */
export function causalPast(trace: Trace, roots: readonly number[]): Past {
  const { events } = trace;
  const lit = new Uint8Array(events.length);
  let start = -1;
  for (const root of roots) {
    if (root < 0 || root >= events.length) continue;
    lit[root] = 1;
    start = Math.max(start, root);
  }
  let size = 0;
  for (let id = start; id >= 0; id--) {
    if (lit[id] === 0) continue;
    size++;
    const { cause, prev } = events[id]!;
    if (cause !== null) lit[cause] = 1;
    if (prev !== null) lit[prev] = 1;
  }
  return { has: (event) => lit[event] === 1, size };
}

/** The events a violation is about: the step after which it was seen. */
export function violationRoots(trace: Trace): number[] {
  const { violation, events } = trace;
  if (violation === null) return [];
  // The run stops at the end of the step, so whatever follows the event belongs to it.
  return Array.from({ length: events.length - violation.event }, (_, i) => violation.event + i);
}
