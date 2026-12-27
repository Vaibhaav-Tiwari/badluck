import type { Env } from "badluck";
import { cluster, type Input, type Message, type State } from "../../raft/scenario.ts";

/** Three servers that crash and come back quickly while they elect their first leader. */
export function scenario(raft: (env: Env<Message, State>) => Promise<void>) {
  const servers = ["s1", "s2", "s3"];
  return cluster(raft, servers, {
    name: "raft-forgotten-vote",
    description: "A Raft cluster whose servers restart during an election.",
    workload: (gen) =>
      gen.ops<Input>({
        count: 2,
        clients: ["alice", "bob"],
        window: [100, 300],
        input: (gen, i) => {
          const at = gen.pick(servers);
          return gen.bool() ? { type: "write", value: `v${i + 1}`, at } : { type: "read", at };
        },
      }),
    faults: { window: [100, 350], crash: { max: 6, restartAfter: [1, 20] } },
    duration: 400,
    network: { base: 5, jitter: 40 },
  });
}
