import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { raft as fixed } from "../../raft/raft.ts";
import { raft as broken } from "./broken.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const raftMembershipChange: Exhibit = {
  slug: "raft-membership-change",
  title: "The bug in the dissertation",
  room: "Raft",
  year: 2015,
  difficulty: "hard",
  summary: "Two changes, each safe on its own, split the cluster in two.",
  story: [
    "Servers sometimes have to be added to a Raft cluster or removed from it. The danger is " +
      "that two groups, each a majority by its own count, decide different things. Raft's " +
      "author proposed a simple method: change one server at a time. A majority before and a " +
      "majority after such a change always share a server. A new membership counts as soon as " +
      "it is in a server's log, even before it is committed.",
    "In 2015 he announced a bug in it. Two leaders may each start a change without knowing " +
      "about the other. Take a cluster of four. The old leader s4 removes s2, but is cut off " +
      "before anyone hears of it. The new leader s1 removes s3. For s1, two of {s1, s2, s4} are " +
      "now a majority. For s4, two of {s1, s3, s4} are. So s1 and s2 can decide one thing, and " +
      "s3 and s4 another.",
    "The fix is a single condition. A new leader must have committed an entry of its own term " +
      "before it may change the membership. Once it has, enough servers hold a newer entry, and " +
      "the forgotten change can never win an election again.",
    "The method had been published in a dissertation, with a safety argument. Two students at " +
      "Carnegie Mellon found the mistake when they tried to formalize it.",
  ],
  lookAt: [
    "s4 leads and appends the members s1, s3, s4 to its own log. Nobody else gets the entry.",
    "s1 is elected and removes s3 right away, before any entry of its own term is committed.",
    "The network splits into s1, s2 and s3, s4. Each side has a majority by its own count.",
    "s1 commits its change with s2. s4 is elected again by s3, and commits the other one. " +
      "From entry 2 on the two sides have different logs.",
  ],
  sources: [
    {
      title: "Diego Ongaro: bug in single-server membership changes, raft-dev, July 10, 2015",
      url: "https://groups.google.com/g/raft-dev/c/t4xj6dJTP6E",
      note:
        "The announcement, with three counterexamples and the fix. The pinned plan " +
        "follows the third, two competing removals. The bug was found by Huanchen Zhang " +
        "and Brandon Amos.",
    },
    {
      title: "Diego Ongaro: Consensus: Bridging Theory and Practice, 2014",
      url: "https://web.stanford.edu/~ouster/cgi-bin/papers/OngaroPhD.pdf",
      note:
        "Chapter 4 describes the method. Joint consensus, the method in the Raft paper, " +
        "is not affected.",
    },
  ],
  simplifications: [
    "A leader sends one entry per server with each heartbeat, every 40 ms. Real " +
      "implementations send many at once and do not wait.",
    "The journal holds the whole state on every line. There are no snapshots, and a restart " +
      "replays the last line.",
    "Commands are not made unique, so a client must not repeat a write whose outcome it does " +
      "not know.",
    "A server that is added starts to count at once. The dissertation lets it catch up first, " +
      "so that the cluster stays available.",
    "No check that somebody leads at the end: a server that never heard of its removal keeps " +
      "asking for votes (section 4.2.3).",
  ],
  code: code["raft-membership-change"],
  program: "raft",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "committed entries never change" },
  budget: { broken: 300, fixed: 1500 },
  odds: { failures: 13, runs: 20000 },
};
