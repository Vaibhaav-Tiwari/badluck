import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { processor as broken } from "./broken.ts";
import { processor as fixed } from "./fixed.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const readWithoutWriteBack: Exhibit = {
  slug: "read-without-write-back",
  title: "The value that came and went",
  room: "Replication",
  year: 1990,
  difficulty: "medium",
  summary: "One client reads the new value. Afterwards another client reads the old one.",
  story: [
    "Three processors keep copies of a value. A write goes to all of them and is finished " +
      "once a majority has it. A read asks a majority and returns the newest value it sees. Any " +
      "two majorities share a processor, so a read always sees the last finished write. What " +
      "could go wrong?",
    "The write that is not finished yet. Suppose the new value has reached only one " +
      "processor. A first read happens to ask that one and returns the new value. Then a second " +
      "read asks the other two, and returns the old value. Time seems to run backwards. If the " +
      "first reader told the second what it had seen, the second would find that it is not " +
      "true.",
    "Attiya, Bar-Noy and Dolev avoid this with a rule that looks odd at first: a read has to " +
      "write. Before it returns a value, it announces it to a majority of the processors. After " +
      "that, every later read is certain to see it, no matter what becomes of the unfinished " +
      "write.",
    "The broken version leaves this step out. Each single read still returns something " +
      "reasonable, a value that was written or is being written. Only the order of two reads " +
      "gives the mistake away, which is why it takes a check of the whole history to notice it.",
  ],
  lookAt: [
    "alice writes v1 at a. The message to b is late and the one to c is lost, so only a has " +
      "it.",
    "bob reads at b, hears from a, and returns v1.",
    "carol reads at c afterwards. She hears from b and c, and gets nothing.",
    "In the fixed version, bob's read first stores v1 at a majority.",
  ],
  sources: [
    {
      title:
        "Attiya, Bar-Noy, Dolev: Sharing Memory Robustly in Message-Passing Systems, " +
        "MIT/LCS/TM-423, 1990",
      url: "https://groups.csail.mit.edu/tds/papers/Attiya/TM-423.pdf",
      note:
        'Section 4 gives the algorithm. "Before finishing the read operation, the reader ' +
        "announces the value it intends to adopt to at least a majority of the " +
        'processors."',
    },
  ],
  simplifications: [
    "The unbounded version of the algorithm: labels are integers that only grow.",
    "The announcement of a reader uses the same message as a write.",
    "There is no known system behind this exhibit. It removes one step of a published " +
      "algorithm to show what the step is for.",
  ],
  code: code["read-without-write-back"],
  program: "processor",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "linearizability", name: "linearizable" },
  budget: { broken: 100, fixed: 5000 },
  odds: { failures: 25, runs: 20000 },
};
