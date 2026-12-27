import type { Fault, Plan, PlanEdit, Trace } from "badluck";

/** The changes this site makes. New faults carry their ids, so that they can be told apart. */
export type Edit = Extract<PlanEdit, { kind: "add-fault" | "remove-fault" | "remove-op" }>;

/** A fault without its id, which is chosen when it is added. */
export type NewFault = Fault extends infer F ? (F extends Fault ? Omit<F, "id"> : never) : never;

export function addFault(plan: Plan, fault: NewFault): Edit {
  const taken = new Set(plan.faults.map((f) => f.id));
  let n = 1;
  while (taken.has(`whatif${n}`)) n++;
  return { kind: "add-fault", fault: { id: `whatif${n}`, ...fault } as Fault };
}

/**
 * Simulated time for a fault that should strike right after an event. Planned faults go first
 * among things at the same instant, so it has to be one microsecond later.
 */
export function justAfter(trace: Trace, event: number): number {
  return Math.round(trace.events[event]!.t * 1000 + 1) / 1000;
}

/** Faults stop working when the world heals. */
export function hasHealed(trace: Trace, event: number): boolean {
  for (let id = Math.min(event, trace.events.length - 1); id >= 0; id--) {
    if (trace.events[id]!.kind === "heal") return true;
  }
  return false;
}
