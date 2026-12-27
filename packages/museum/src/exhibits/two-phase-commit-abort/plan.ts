import type { Plan } from "badluck";

/** The network fails when both votes have arrived and the decision has not been sent. */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [{ id: "op1", client: "alice", at: 0, input: "order1" }],
  faults: [
    {
      id: "partition1",
      kind: "partition",
      at: 17,
      duration: 100,
      groups: [["coordinator"], ["stock"]],
    },
  ],
};
