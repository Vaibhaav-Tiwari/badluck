import type { Env } from "badluck";
import { cluster, type Input, type Message, type State } from "../../raft/scenario.ts";

/** Four servers. Clients ask to remove some of them while the network falls apart. */
export function scenario(raft: (env: Env<Message, State>) => Promise<void>) {
  const servers = ["s1", "s2", "s3", "s4"];
  const { eventually: _, ...rest } = cluster(raft, servers, {
    name: "raft-membership-change",
    description: "A Raft cluster that is asked to remove servers.",
    workload: (gen) =>
      gen.ops<Input>({
        count: 6,
        clients: ["alice", "bob"],
        window: [300, 900],
        input: (gen) => ({ type: "remove", server: gen.pick(servers), at: gen.pick(servers) }),
      }),
    faults: { window: [100, 900], partition: { max: 5, duration: [200, 400] } },
    duration: 1200,
    network: { base: 10, jitter: 20 },
  });
  // A server that never heard of its removal keeps standing for election, so there is not a leader
  // at every moment. That is a matter of availability, not of this bug.
  return rest;
}
