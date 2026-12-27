import type { Env } from "badluck";
import { cluster, type Input, type Message, type State } from "../../raft/scenario.ts";

/** Three servers, one of which is cut off every now and then for longer than an election takes. */
export function scenario(raft: (env: Env<Message, State>) => Promise<void>) {
  const servers = ["s1", "s2", "s3"];
  return cluster(raft, servers, {
    name: "raft-figure-8",
    description: "A Raft cluster that changes its leader again and again.",
    workload: (gen) =>
      gen.ops<Input>({
        count: 8,
        clients: ["alice", "bob"],
        window: [100, 700],
        input: (gen, i) => ({ type: "write", value: `v${i + 1}`, at: gen.pick(servers) }),
      }),
    faults: { window: [100, 1900], partition: { max: 9, duration: [200, 350] } },
    duration: 2000,
  });
}
