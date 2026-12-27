import type { Plan } from "badluck";

/** s1 leads and is cut off. The others elect s2 and take a write that s1 never hears of. */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [
    { id: "op1", client: "alice", at: 400, input: { type: "write", value: "v1", at: "s2" } },
    { id: "op2", client: "bob", at: 550, input: { type: "read", at: "s1" } },
  ],
  faults: [
    { id: "partition1", kind: "partition", at: 260, duration: 500, groups: [["s1"], ["s2", "s3"]] },
  ],
};
