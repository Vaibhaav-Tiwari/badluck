import type { Plan } from "badluck";

/** The write of v1 gets stuck: only a has it while the two reads happen. */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [
    { id: "op1", client: "alice", at: 0, input: { type: "write", value: "v1" } },
    { id: "op2", client: "bob", at: 20, input: { type: "read", at: "b" } },
    { id: "op3", client: "carol", at: 60, input: { type: "read", at: "c" } },
  ],
  faults: [
    { id: "partition1", kind: "partition", at: 0, duration: 200, groups: [["a"], ["c"]] },
    { id: "delay1", kind: "delay", message: "a>b#store#0", by: 200 },
  ],
};
