import type { Fault, Plan, PlanEdit, Trace } from "badluck";

/** A fault without its id, which is chosen when it is added. */
export type NewFault = Fault extends infer F ? (F extends Fault ? Omit<F, "id"> : never) : never;

export function applyEdits(plan: Plan, edits: readonly PlanEdit[]): Plan {
  let { ops, faults } = plan;
  for (const edit of edits) {
    if (edit.kind === "add-fault") faults = [...faults, edit.fault];
    else if (edit.kind === "remove-fault") faults = faults.filter((f) => f.id !== edit.id);
    else ops = ops.filter((op) => op.id !== edit.id);
  }
  return { ...plan, ops, faults };
}

export function addFault(plan: Plan, fault: NewFault): PlanEdit {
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
