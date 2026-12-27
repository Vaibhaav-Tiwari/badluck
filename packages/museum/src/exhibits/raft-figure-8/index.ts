import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { raft as fixed } from "../../raft/raft.ts";
import { raft as broken } from "./broken.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const raftFigure8: Exhibit = {
  slug: "raft-figure-8",
  title: "Figure 8",
  room: "Raft",
  year: 2014,
  difficulty: "hard",
  summary:
    "An entry is on a majority of the servers and counts as final. Then a new leader replaces " +
    "it.",
  story: [
    "A Raft leader sends each entry of its log to the other servers. Once a majority has the " +
      "entry, it is committed: final, and confirmed to the client. The paper adds an exception " +
      "that is easy to overlook, and devotes its figure 8 to it. A leader must not do this with " +
      "entries from an earlier term.",
    "The reason is how leaders are elected. A server votes only for candidates whose log is " +
      "at least as complete as its own, and the term of the last entry counts more than the " +
      "length. Say an old entry from term 1 has just reached a majority. Somewhere there is a " +
      "server that led in term 2 and still has an entry of its own from then. Term 2 beats term " +
      "1, so it can win the next election with votes from the very servers that hold the old " +
      "entry, and replace it.",
    "So being on a majority is not enough. The leader must first get an entry of its own term " +
      "onto a majority. After that, the server from term 2 cannot win any more, and all earlier " +
      "entries are safe as well.",
    "The broken version counts copies without looking at the term. It takes three changes of " +
      "leader and three badly timed interruptions to replace an entry that was final. Among the " +
      "random plans of this exhibit, only about one in a thousand gets there.",
  ],
  lookAt: [
    "s1 leads term 1 and is cut off. It writes v1 to its own log only.",
    "s2 is elected for term 2 and is cut off as well, with an entry of its own at the same " +
      "position.",
    "s1 leads again, by now in term 4, and copies v1 to s3. That makes two of three, so it " +
      "commits v1 as entry 2.",
    "s1 is cut off before its entry of term 4 gets through. s2 wins with the vote of s3, " +
      "since term 2 is later than term 1.",
    "s2 replaces v1 on s3 and commits its own entry 2. The servers have now applied different " +
      "things.",
  ],
  sources: [
    {
      title:
        "Ongaro and Ousterhout: In Search of an Understandable Consensus Algorithm " +
        "(Extended Version), 2014",
      url: "https://raft.github.io/raft.pdf",
      note:
        'Figure 8 and section 5.4.2: "Raft never commits log entries from previous terms ' +
        'by counting replicas."',
    },
  ],
  simplifications: [
    "A leader sends one entry per server with each heartbeat, every 40 ms. Real " +
      "implementations send many at once and do not wait.",
    "The journal holds the whole state on every line. There are no snapshots, and a restart " +
      "replays the last line.",
    "Commands are not made unique, so a client must not repeat a write whose outcome it does " +
      "not know.",
    "Three servers are enough to show the problem. The figure in the paper has five.",
    "New leaders add an entry that does nothing (section 8). It plays the part of the " +
      "competing entry in the figure.",
    "A leader that is deposed forgets which clients are waiting, so alice never hears that v1 " +
      "was committed. The damage shows in the servers, which have applied different entries.",
  ],
  code: code["raft-figure-8"],
  program: "raft",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "committed entries never change" },
  budget: { broken: 200, fixed: 1500 },
  odds: { failures: 18, runs: 20000 },
};
