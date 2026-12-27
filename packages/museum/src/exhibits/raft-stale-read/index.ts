import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { raft as fixed } from "../../raft/raft.ts";
import { raft as broken } from "./broken.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const raftStaleRead: Exhibit = {
  slug: "raft-stale-read",
  title: "The leader who had been replaced",
  room: "Raft",
  year: 2014,
  difficulty: "medium",
  summary: "The leader answers from memory. It just does not know that it is no longer the leader.",
  story: [
    "In Raft all writes go through the leader, and the leader knows every committed entry. So " +
      "it seems obvious that it can answer reads from its own memory, without asking anyone.",
    "But a leader is only ever the leader as far as it knows. If it is cut off from the " +
      "others, they elect a new one after a short time and carry on. The old leader hears " +
      "nothing of this. Clients that still reach it get the value from before, although newer " +
      "writes were confirmed long ago.",
    "Raft allows two leaders at once, as long as their terms differ. For writes this does no " +
      "harm, because the old leader cannot reach a majority. A read that asks no one skips this " +
      "check.",
    "The fix makes it ask. When a read comes in, the leader sends a round of heartbeats and " +
      "answers only after a majority has replied. That proves that nobody else had been elected " +
      "when the read arrived. This takes one round of messages, but no write to the disk.",
    "It has happened in practice. In 2014 Kyle Kingsbury found that etcd and Consul returned " +
      "the local state of any node that believed itself to be the leader, even for reads that " +
      "were called consistent.",
  ],
  lookAt: [
    "s1 leads, and is cut off from s2 and s3.",
    "They elect s2. It takes the write of v1 and confirms it to alice.",
    "bob asks s1, which still believes that it leads. It answers at once, with the old value.",
    "In the fixed version s1 waits for a majority that never replies, and bob gets no answer " +
      "rather than a wrong one.",
  ],
  sources: [
    {
      title:
        "Ongaro and Ousterhout: In Search of an Understandable Consensus Algorithm " +
        "(Extended Version), 2014",
      url: "https://raft.github.io/raft.pdf",
      note:
        "Section 8 names the two precautions that reads need: a committed entry of the " +
        "current term, and an exchange of heartbeats with a majority.",
    },
    {
      title: "Diego Ongaro: Consensus: Bridging Theory and Practice, 2014",
      url: "https://web.stanford.edu/~ouster/cgi-bin/papers/OngaroPhD.pdf",
      note: "Section 6.4 describes the steps that the fixed version follows.",
    },
    {
      title: "Kyle Kingsbury: Jepsen: etcd and Consul, 2014",
      url: "https://aphyr.com/posts/316-jepsen-etcd-and-consul",
      note: "Finds stale reads in both systems, as they were in 2014.",
    },
  ],
  simplifications: [
    "A leader sends one entry per server with each heartbeat, every 40 ms. Real " +
      "implementations send many at once and do not wait.",
    "The journal holds the whole state on every line. There are no snapshots, and a restart " +
      "replays the last line.",
    "Commands are not made unique, so a client must not repeat a write whose outcome it does " +
      "not know.",
    "This is not the code of etcd or Consul.",
  ],
  code: code["raft-stale-read"],
  program: "raft",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "linearizability", name: "linearizable" },
  budget: { broken: 100, fixed: 1500 },
  odds: { failures: 225, runs: 20000 },
};
