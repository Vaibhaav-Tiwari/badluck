import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { replica as broken } from "./broken.ts";
import { replica as fixed } from "./fixed.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const lastWriteWins: Exhibit = {
  slug: "last-write-wins",
  title: "The write from the past",
  room: "Time",
  year: 2013,
  difficulty: "medium",
  summary: "A write succeeds on a majority of the servers and is never seen by anyone.",
  story: [
    "Three replicas store one value. Every write carries the time at which it was made, and " +
      "if replicas disagree, the later time wins. Simple, and no replica has to ask the others " +
      "first.",
    "But whose time? In the broken version each server uses its own clock. One of them is 100 " +
      "ms fast. It takes the first write and marks it with a time that has not come yet. A " +
      "moment later somebody writes a new value through another server, whose clock is right. " +
      "All replicas confirm that they have it. They also compare the times, find that the new " +
      "write is older than what they hold, and drop it. The next read returns the first value. " +
      "Nothing failed, no error was reported, and the write is gone for good.",
    "Kyle Kingsbury described this in 2013 for Cassandra, and for Riak when it is set to " +
      "last-write-wins. As he notes, the database does what it promises. It is the clocks that " +
      "do not match the order in which things happened.",
    "The fix is to count instead of measuring time. Before writing, a server asks a majority " +
      "for the highest number so far, and uses the next one. That costs one more round of " +
      "messages, and then no clock can do any harm.",
  ],
  lookAt: [
    "The clock of server a jumps ahead by 100 ms.",
    "alice writes v1 through a. Its stamp is about 100 too high.",
    "bob writes v2 through b. The stamp is lower, all replicas drop it, and bob is told that " +
      "it was written.",
    "bob reads, and gets v1.",
  ],
  sources: [
    {
      title: "Kyle Kingsbury: The trouble with timestamps, 2013",
      url: "https://aphyr.com/posts/299-the-trouble-with-timestamps",
      note:
        'The section "Monotonic reads and writes" has this schedule: B reads w1 and ' +
        "writes w2 with a lower timestamp, and w2 is gone forever. Recommends logical " +
        "clocks where safety is critical.",
    },
  ],
  simplifications: [
    "This is not the code of Cassandra or Riak. All three nodes are replicas, and there is " +
      "one value and no deletion.",
    "Reads write the newest value back to a majority, so that clocks are the only possible " +
      "cause of a wrong answer.",
    "A server never uses the same time twice, so only the disagreement between servers " +
      "matters.",
  ],
  code: code["last-write-wins"],
  program: "replica",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "linearizability", name: "linearizable" },
  budget: { broken: 100, fixed: 5000 },
  odds: { failures: 472, runs: 20000 },
};
