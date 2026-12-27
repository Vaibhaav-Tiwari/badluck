import type { Plan } from "badluck";
import { describeFault, describeOp } from "./describe.ts";

/** One fault or operation of a plan that is being shrunk. */
export interface Item {
  id: string;
  text: string;
  kind: "fault" | "op";
  gone: boolean;
}

/** Updates the list after a step: what is no longer in the plan is crossed off, not forgotten. */
export function crossOff(items: readonly Item[], plan: Plan): Item[] {
  const present = new Map<string, Item>();
  for (const fault of plan.faults) {
    const item = { id: fault.id, text: describeFault(fault), kind: "fault" as const, gone: false };
    present.set(`fault ${fault.id}`, item);
  }
  for (const op of plan.ops) {
    present.set(`op ${op.id}`, { id: op.id, text: describeOp(op), kind: "op", gone: false });
  }
  const next = items.map((item) => {
    const key = `${item.kind} ${item.id}`;
    const now = present.get(key);
    present.delete(key);
    return now ?? { ...item, gone: true };
  });
  return [...next, ...present.values()];
}
