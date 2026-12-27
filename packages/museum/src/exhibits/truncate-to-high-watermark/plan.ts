import type { Plan } from "badluck";

/**
 * broker2 restarts before it knows that m1 is on both brokers, and broker1 fails before broker2 has
 * fetched m1 again.
 */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [{ id: "op1", client: "alice", at: 40, input: "m1" }],
  faults: [
    { id: "crash1", kind: "crash", node: "broker2", at: 60, restartAfter: 5, disk: "keep" },
    { id: "crash2", kind: "crash", node: "broker1", at: 75, restartAfter: null, disk: "keep" },
  ],
};
