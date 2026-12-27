import type { Env } from "badluck";
import { cluster, type Input, type Message, type State } from "../../raft/scenario.ts";

/** Three servers, one of which is cut off from the others, but not from its clients. */
export function scenario(raft: (env: Env<Message, State>) => Promise<void>) {
  const servers = ["s1", "s2", "s3"];
  return cluster(raft, servers, {
    name: "raft-stale-read",
    description: "Clients read and write one value while leaders lose touch with the others.",
    workload: (gen) =>
      gen.ops<Input>({
        count: 12,
        clients: ["alice", "bob", "carol"],
        window: [100, 900],
        input: (gen, i) => {
          const at = gen.pick(servers);
          return gen.bool() ? { type: "write", value: `v${i + 1}`, at } : { type: "read", at };
        },
      }),
    faults: { partition: { max: 3, duration: [200, 500] } },
    duration: 1000,
  });
}
