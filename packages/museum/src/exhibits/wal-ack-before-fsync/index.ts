import type { Exhibit } from "../../exhibit.ts";
import { ledger as broken } from "./broken.ts";
import { ledger as fixed } from "./fixed.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const walAckBeforeFsync: Exhibit = {
  slug: "wal-ack-before-fsync",
  title: "Acknowledged before fsync",
  room: "Disks",
  summary: "The log was written before the client got its answer, but it was not on the disk yet.",
  story: [
    "A database appends every change to a log before it answers, so that it can recover after a " +
      "crash. The broken version does exactly that, and still loses entries it confirmed.",
    "Appending to a file hands the bytes to the operating system, which keeps them in memory and " +
      "writes them out later. If the power fails first, they are gone. Only fsync waits until the " +
      "bytes are on the disk.",
    "The fix is one line: fsync the log before answering. If only the process crashes, both " +
      "versions behave the same, because the operating system lives on. That is why killing the " +
      "process in a test does not reveal this bug.",
  ],
  sources: [
    {
      title: "PostgreSQL 18 documentation, section 28.4: Asynchronous Commit",
      url: "https://www.postgresql.org/docs/18/wal-async-commit.html",
      note:
        "PostgreSQL waits for the flush by default. It offers the behaviour of the broken version " +
        "as an option and describes the window in which confirmed transactions can be lost.",
    },
  ],
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "acknowledged entries are kept" },
  budget: { broken: 20, fixed: 2000 },
};
