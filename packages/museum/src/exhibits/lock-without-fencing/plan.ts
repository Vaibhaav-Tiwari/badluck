import type { Plan } from "badluck";

/** worker1 freezes while it holds the lock, until after worker2 is done. */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [
    { id: "op1", client: "alice", at: 0, input: { worker: "worker1", item: "item1" } },
    { id: "op2", client: "bob", at: 50, input: { worker: "worker2", item: "item2" } },
  ],
  faults: [{ id: "pause1", kind: "pause", node: "worker1", at: 30, duration: 170 }],
};
