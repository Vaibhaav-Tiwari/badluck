import type { Plan } from "badluck";

/** The clock of a is 100 ms fast. The network is perfect. */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [
    { id: "op1", client: "alice", at: 10, input: { type: "write", at: "a", value: "v1" } },
    { id: "op2", client: "bob", at: 60, input: { type: "write", at: "b", value: "v2" } },
    { id: "op3", client: "bob", at: 110, input: { type: "read", at: "b" } },
  ],
  faults: [{ id: "clock1", kind: "clock", node: "a", at: 0, jump: 100 }],
};
