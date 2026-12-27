import { BadluckError } from "./errors.ts";
import { run } from "./run.ts";
import type { AnyScenario, CrashDisk, Fault, MessageKey, NodeId, Plan, Trace } from "./types.ts";

/**
 * One change to a plan.
 *
 * A crash or pause at the time of an event comes before that event. To let the event happen
 * first, add 0.001 ms.
 */
export type PlanEdit =
  | { kind: "drop"; message: MessageKey }
  /** Adds `by` ms to whatever latency the message already has. */
  | { kind: "delay"; message: MessageKey; by: number }
  | { kind: "duplicate"; message: MessageKey; by?: number }
  /** Stays down unless `restartAfter` is given. `disk` is `lose-unsynced` unless given. */
  | { kind: "crash"; node: NodeId; at: number; restartAfter?: number | null; disk?: CrashDisk }
  | { kind: "pause"; node: NodeId; at: number; duration: number }
  | { kind: "add-fault"; fault: Fault }
  | { kind: "remove-fault"; id: string }
  | { kind: "remove-op"; id: string };

/** Runs the trace's plan again with something changed. What came before the change is the same. */
export async function whatIf(
  scenario: AnyScenario,
  trace: Trace,
  edit: PlanEdit | readonly PlanEdit[],
): Promise<Trace> {
  return run(scenario, editPlan(trace.plan, edit));
}

/** Applies the changes to a copy of the plan. New faults get unused ids such as `drop1`. */
export function editPlan(plan: Plan, edit: PlanEdit | readonly PlanEdit[]): Plan {
  return (Array.isArray(edit) ? edit : [edit]).reduce(applyEdit, plan);
}

function applyEdit(plan: Plan, edit: PlanEdit): Plan {
  switch (edit.kind) {
    case "remove-fault":
      need(plan.faults, edit.id, "fault");
      return { ...plan, faults: plan.faults.filter(({ id }) => id !== edit.id) };
    case "remove-op":
      need(plan.ops, edit.id, "operation");
      return { ...plan, ops: plan.ops.filter(({ id }) => id !== edit.id) };
    case "add-fault":
      return { ...plan, faults: [...plan.faults, edit.fault] };
    default: {
      const taken = new Set(plan.faults.map(({ id }) => id));
      let n = 1;
      while (taken.has(`${edit.kind}${n}`)) n++;
      const id = `${edit.kind}${n}`;
      const fault: Fault =
        edit.kind === "crash"
          ? { id, restartAfter: null, disk: "lose-unsynced", ...edit }
          : { id, ...edit };
      return { ...plan, faults: [...plan.faults, fault] };
    }
  }
}

function need(items: readonly { id: string }[], id: string, what: string): void {
  if (!items.some((item) => item.id === id)) {
    throw new BadluckError("invalid-plan", `the plan has no ${what} "${id}" to remove`);
  }
}
