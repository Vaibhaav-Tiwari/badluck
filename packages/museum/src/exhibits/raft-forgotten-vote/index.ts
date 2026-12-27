import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { raft as fixed } from "../../raft/raft.ts";
import { raft as broken } from "./broken.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const raftForgottenVote: Exhibit = {
  slug: "raft-forgotten-vote",
  title: "Two leaders in one term",
  room: "Raft",
  year: 2014,
  difficulty: "medium",
  summary: "A server votes, restarts, and votes again for somebody else.",
  story: [
    "Raft divides time into terms, and each term has at most one leader. That follows from " +
      "two simple facts: a leader needs the votes of a majority, and every server votes only " +
      "once per term. Two candidates cannot both get a majority, because some server would have " +
      "to vote for both.",
    "Voting once means remembering the vote, also after a restart. The Raft paper lists three " +
      "things that must be on the disk before a server answers any message: the current term, " +
      "the vote in this term, and the log. The broken version saves the term and the log, and " +
      "forgets about the vote.",
    "So a server votes for s1, restarts within a few milliseconds, and knows the term but not " +
      "that it has voted. The next candidate of the same term asks, and gets its vote too. Now " +
      "there are two leaders in the same term. Both add entries under the same term number, and " +
      "Raft relies on such entries being identical if their positions are. From here on, " +
      "everything it guarantees is off.",
    "A quick restart is all it takes, which is just what a supervisor does with a process " +
      "that has crashed. A slow one usually hides the bug, because by then the election is over " +
      "and the term has passed.",
  ],
  lookAt: [
    "s1 stands for election in term 1. s2 votes for it, and s1 leads.",
    "s2 restarts. It still knows term 1, but its `votedFor` is empty.",
    "s3 cannot hear s1 and stands for election, also in term 1.",
    "s2 votes a second time, and s3 leads as well.",
  ],
  sources: [
    {
      title:
        "Ongaro and Ousterhout: In Search of an Understandable Consensus Algorithm " +
        "(Extended Version), 2014",
      url: "https://raft.github.io/raft.pdf",
      note:
        'Figure 2 lists votedFor under "Persistent state on all servers (updated on ' +
        'stable storage before responding to RPCs)". Figure 3 states Election Safety.',
    },
    {
      title: "Diego Ongaro: Consensus: Bridging Theory and Practice, 2014",
      url: "https://web.stanford.edu/~ouster/cgi-bin/papers/OngaroPhD.pdf",
      note:
        'Section 3.8: persisting the vote "is necessary to prevent the server from voting ' +
        'twice in the same term".',
    },
  ],
  simplifications: [
    "A leader sends one entry per server with each heartbeat, every 40 ms. Real " +
      "implementations send many at once and do not wait.",
    "The journal holds the whole state on every line. There are no snapshots, and a restart " +
      "replays the last line.",
    "Commands are not made unique, so a client must not repeat a write whose outcome it does " +
      "not know.",
    "The sources state the rule, not a product that broke it.",
  ],
  code: code["raft-forgotten-vote"],
  program: "raft",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "at most one leader per term" },
  budget: { broken: 100, fixed: 1500 },
  odds: { failures: 62, runs: 20000 },
};
