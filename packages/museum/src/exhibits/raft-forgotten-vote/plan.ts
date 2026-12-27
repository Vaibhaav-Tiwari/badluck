import type { Plan } from "badluck";

/**
 * s2 restarts between two candidates of the same term. The partition keeps s3 from hearing that s1
 * already leads.
 */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [],
  faults: [
    { id: "partition1", kind: "partition", at: 0, duration: 200, groups: [["s1"], ["s3"]] },
    { id: "crash1", kind: "crash", node: "s2", at: 160, restartAfter: 5, disk: "keep" },
  ],
};
