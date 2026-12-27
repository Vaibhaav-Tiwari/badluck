import type { Plan } from "badluck";

/**
 * The rename reaches the disk and the contents do not. Which part survives a `torn` crash depends on
 * the seed; 50 is one where the file is left empty.
 */
export const plan: Plan = {
  version: 1,
  seed: 50,
  jitter: "calm",
  ops: [{ id: "op1", client: "alice", at: 0, input: "theme1" }],
  faults: [{ id: "crash1", kind: "crash", node: "laptop", at: 20, restartAfter: 10, disk: "torn" }],
};
