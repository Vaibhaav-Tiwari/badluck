import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { system as broken } from "./broken.ts";
import { system as fixed } from "./fixed.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const lockWithoutFencing: Exhibit = {
  slug: "lock-without-fencing",
  title: "The lock that ran out",
  room: "Time",
  year: 2016,
  difficulty: "easy",
  summary: "Only one worker at a time holds the lock, and still two of them write.",
  story: [
    "Two workers add items to a file in shared storage. Each reads the file, changes it and " +
      "writes it back, and takes a lock first so that they do not overwrite each other. The " +
      "lock service is flawless.",
    "A worker could crash while it holds the lock, so the lock has a time limit: it is a " +
      "lease. Now a worker takes the lock, reads the file and freezes, perhaps for garbage " +
      "collection. The lease ends, another worker gets the lock, adds its item and confirms it. " +
      "Then the first one wakes up. It has not noticed anything, and writes back its old copy. " +
      "The confirmed item is gone.",
    "Looking at the clock before writing does not help, since the worker can freeze right " +
      "after looking. Martin Kleppmann made this argument about Redlock, a locking algorithm " +
      "for Redis, and proposed fencing tokens. The lock service gives out a higher number each " +
      "time, workers pass it on to the storage, and the storage refuses a number lower than the " +
      "highest it has seen.",
    "One detail turned up while building this exhibit. If only writes carry the token, a " +
      "delayed write can still slip in after the next worker has read the file and before it " +
      "writes. For read-change-write, reads need the token too.",
  ],
  lookAt: [
    "worker1 gets lease 1 and reads the empty file. Then it freezes.",
    "Lease 1 runs out and worker2 gets lease 2. It adds item2, and bob is told so.",
    "worker1 wakes up and finishes what it had begun. The file now has item1 only.",
    "In the fixed version the storage refuses that write, because it has seen token 2.",
  ],
  sources: [
    {
      title: "Martin Kleppmann: How to do distributed locking, 2016",
      url: "https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html",
      note:
        "Shows this schedule, notes that HBase used to have the problem, and introduces " +
        'fencing tokens. The exhibit is about the section "Protecting a resource with a ' +
        'lock", which applies to any lock with a time limit, not to Redlock alone.',
    },
  ],
  simplifications: [
    "One lock server that never fails stands in for the five of Redlock. The bug does not " +
      "need a fault in the lock service.",
    "The lock service and the storage keep their state in memory, and nothing crashes.",
  ],
  code: code["lock-without-fencing"],
  program: "system",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "confirmed items stay in the file" },
  budget: { broken: 50, fixed: 5000 },
  odds: { failures: 2620, runs: 20000 },
};
