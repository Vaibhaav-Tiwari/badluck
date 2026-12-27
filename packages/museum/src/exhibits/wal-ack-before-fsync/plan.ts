import type { Plan } from "badluck";

/** The power fails after the acknowledgement and before the operating system wrote the log. */
export const plan: Plan = {
  version: 1,
  seed: 1,
  jitter: "calm",
  ops: [{ id: "op1", client: "alice", at: 0, input: "entry1" }],
  faults: [
    {
      id: "crash1",
      kind: "crash",
      node: "db",
      at: 20,
      restartAfter: 10,
      disk: "lose-unsynced",
    },
  ],
};
