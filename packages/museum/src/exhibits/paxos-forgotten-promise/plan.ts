import type { Plan } from "badluck";

/**
 * b restarts between its promise to c and the arrival of the older proposal from a. The partition
 * keeps a and c from noticing each other.
 */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [
    { id: "op1", client: "alice", at: 0, input: { at: "a", value: "v1" } },
    { id: "op2", client: "bob", at: 7, input: { at: "c", value: "v2" } },
  ],
  faults: [
    { id: "partition1", kind: "partition", at: 0, duration: 100, groups: [["a"], ["c"]] },
    { id: "crash1", kind: "crash", node: "b", at: 19, restartAfter: 1, disk: "keep" },
  ],
};
