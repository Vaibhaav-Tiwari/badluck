import type { Plan } from "badluck";

/**
 * Cut off in turn: s1 before it can copy v1, s2 right after its election, and s1 again as soon as
 * v1 is on two servers.
 */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [{ id: "op1", client: "alice", at: 270, input: { type: "write", value: "v1", at: "s1" } }],
  faults: [
    { id: "partition1", kind: "partition", at: 260, duration: 130, groups: [["s1"], ["s2", "s3"]] },
    { id: "partition2", kind: "partition", at: 390, duration: 230, groups: [["s2"], ["s1", "s3"]] },
    { id: "partition3", kind: "partition", at: 620, duration: 400, groups: [["s1"], ["s2", "s3"]] },
  ],
};
