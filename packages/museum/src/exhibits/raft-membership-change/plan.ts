import type { Plan } from "badluck";

/**
 * s4 removes s2 while it is cut off. Its successor s1 removes s3 at once. Then the network splits
 * along the line between the two.
 */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [
    { id: "op1", client: "alice", at: 280, input: { type: "remove", server: "s2", at: "s4" } },
    { id: "op2", client: "bob", at: 360, input: { type: "remove", server: "s3", at: "s1" } },
  ],
  faults: [
    {
      id: "partition1",
      kind: "partition",
      at: 270,
      duration: 100,
      groups: [["s4"], ["s1", "s2", "s3"]],
    },
    {
      id: "partition2",
      kind: "partition",
      at: 370,
      duration: 400,
      groups: [
        ["s3", "s4"],
        ["s1", "s2"],
      ],
    },
  ],
};
