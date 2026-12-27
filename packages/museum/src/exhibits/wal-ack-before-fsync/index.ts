import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { ledger as broken } from "./broken.ts";
import { ledger as fixed } from "./fixed.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const walAckBeforeFsync: Exhibit = {
  slug: "wal-ack-before-fsync",
  title: "Acknowledged before fsync",
  room: "Disks",
  year: 2025,
  difficulty: "easy",
  summary: "The log was written before the client got its answer, but it was not on the disk yet.",
  story: [
    "A database appends every change to a log before it answers, so that it can recover after " +
      "a crash. The broken version does exactly that, and still loses entries it confirmed.",
    "Appending to a file only hands the bytes to the operating system. It keeps them in " +
      "memory and writes them to the disk some time later, because that is much faster. If the " +
      "power fails first, they are gone. The fsync call waits until the bytes really are on the " +
      "disk.",
    "The fix is one line: fsync the log, then answer. This costs time on every change, and so " +
      "some databases let you choose. PostgreSQL calls the fast way asynchronous commit. Its " +
      "documentation states plainly that a crash may lose the last few transactions, although " +
      "their clients were told that they succeeded. That is a fair trade for some data, as long " +
      "as somebody made it on purpose.",
    "If only the process dies, both versions behave the same, because the operating system " +
      "lives on and still writes the bytes. That is why killing the process in a test does not " +
      "reveal this bug. It takes a power failure, or a simulated one.",
  ],
  lookAt: [
    "The append to `wal`, and that no fsync follows it.",
    "The answer to alice: she may now rely on entry1.",
    "The power failure. In the disk view, `wal` has bytes that were buffered and never " +
      "durable.",
    "After the restart the log is gone, and entry1 with it.",
  ],
  sources: [
    {
      title: "PostgreSQL 18 documentation, section 28.4: Asynchronous Commit",
      url: "https://www.postgresql.org/docs/18/wal-async-commit.html",
      note:
        "PostgreSQL waits for the flush by default. It offers the behaviour of the broken " +
        "version as an option and describes the window in which confirmed transactions " +
        "can be lost.",
    },
  ],
  simplifications: [
    "The log is the only file. A real database also has data files that the log protects.",
  ],
  code: code["wal-ack-before-fsync"],
  program: "ledger",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "acknowledged entries are kept" },
  budget: { broken: 20, fixed: 2000 },
  odds: { failures: 8105, runs: 20000 },
};
