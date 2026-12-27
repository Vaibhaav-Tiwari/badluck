# @badluck/museum

Documented protocol bugs. Each exhibit is a directory in `src/exhibits`, named after its slug:

| File          | Contents                                                                      |
| ------------- | ----------------------------------------------------------------------------- |
| `broken.ts`   | The program with the bug                                                      |
| `fixed.ts`    | The same program, corrected. Keep the diff small: it is shown to readers      |
| `scenario.ts` | Message and state types, and `scenario(program)`: clients, faults, invariants |
| `plan.ts`     | A small plan that breaks `broken`, in `calm` mode                             |
| `index.ts`    | Title, story, sources, simplifications and search budgets, as an `Exhibit`    |

`broken.ts` and `fixed.ts` export the same name and import nothing but types, so that they can be
shown and edited on their own. To run edited code, pass that export to `exhibit.scenario`.

The four Raft exhibits share one correct implementation, `src/raft/raft.ts`. Each bug is one edit to
it, listed in `scripts/raft-bugs.ts`. The `broken.ts` files are generated from that.

```sh
pnpm --filter @badluck/museum generate   # after changing any code: updates what is derived from it
pnpm test                                # pinned plans, mechanisms and small budgets
pnpm --filter @badluck/museum soak       # 20,000 random plans per version and exhibit
```

## Adding an exhibit

Copy `wal-ack-before-fsync`, list the new exhibit in `src/index.ts` and run `generate`. The tests
in `test/exhibits.test.ts` pick it up from there. They check that:

- the pinned plan breaks the broken version with the stated violation, and not the fixed version;
- removing any single fault or operation from the pinned plan makes the violation disappear;
- `shrink` finds no smaller plan than the pinned one;
- random plans break the broken version within `budget.broken` runs;
- the fixed version survives `budget.fixed` random plans. This is evidence within that budget, not
  a proof.

Then add a test to `test/mechanisms.test.ts` which checks that the broken version fails for the
reason the story gives. Link only to sources you have opened and read, say what was simplified, and
do not attribute a bug to a product unless the source does.

The pinned plans were written by hand to match the scenario in the source, then run. They were also
compared with plans from `search` and `shrink` (6 seeds of up to 4,000 runs per exhibit). None of
those had fewer faults and operations, and some had more, so the hand-written ones were kept.

## How often random plans find the bugs

Printed by `pnpm --filter @badluck/museum soak` with seeds 0 to 19,999. The numbers are the same on
every machine. "Other violations" are runs of the broken version that broke another rule first,
as a consequence of the same bug. "Fixed fails" counts violations, and histories the
linearizability checker could not decide. A zero there means that no violation was found in these
runs, and nothing more.

| Exhibit                    | First failing seed |   Broken fails | Other violations | Fixed fails |
| -------------------------- | -----------------: | -------------: | ---------------: | ----------: |
| last-write-wins            |                 19 |  472 of 20,000 |                0 | 0 of 20,000 |
| lock-without-fencing       |                  0 | 2620 of 20,000 |                0 | 0 of 20,000 |
| paxos-forgotten-promise    |                756 |   16 of 20,000 |                0 | 0 of 20,000 |
| raft-figure-8              |                 40 |   18 of 20,000 |                0 | 0 of 20,000 |
| raft-forgotten-vote        |                 16 |   62 of 20,000 |                0 | 0 of 20,000 |
| raft-membership-change     |                215 |   13 of 20,000 |                2 | 0 of 20,000 |
| raft-stale-read            |                 33 |  225 of 20,000 |                0 | 0 of 20,000 |
| read-without-write-back    |                 35 |   25 of 20,000 |                0 | 0 of 20,000 |
| rename-without-fsync       |                  0 | 7861 of 20,000 |                0 | 0 of 20,000 |
| truncate-to-high-watermark |                250 |   32 of 20,000 |                0 | 0 of 20,000 |
| two-phase-commit-abort     |                  1 | 1214 of 20,000 |              404 | 0 of 20,000 |
| wal-ack-before-fsync       |                  0 | 8105 of 20,000 |                0 | 0 of 20,000 |

The settings of each scenario were tuned so that the bug turns up in a reasonable time. The numbers
say nothing about how likely a bug is in a real system.

## Known gaps

- The Raft scenarios use a fast disk (1.1 ms for an append and a sync). A server that answers before
  its log is on the disk is rarely caught that way. `test/raft.test.ts` covers this with a slow one.
- There is no check that a leader exists at the end of `raft-membership-change`. A server that
  never heard of its removal keeps asking for votes, and can delay the next election.
