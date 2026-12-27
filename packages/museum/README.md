# @badluck/museum

Documented protocol bugs. Each exhibit is a directory in `src/exhibits`, named after its slug:

| File          | Contents                                                                      |
| ------------- | ----------------------------------------------------------------------------- |
| `broken.ts`   | The program with the bug                                                      |
| `fixed.ts`    | The same program, corrected. Keep the diff small: it is shown to readers      |
| `scenario.ts` | Message and state types, and `scenario(program)`: clients, faults, invariants |
| `plan.ts`     | The smallest plan that breaks `broken`, in `calm` mode                        |
| `index.ts`    | Title, story, sources and search budgets, as an `Exhibit`                     |

`broken.ts` and `fixed.ts` export the same name and import nothing but types, so that they can be
shown and edited on their own.

To add one, copy `wal-ack-before-fsync`, then list the new exhibit in `src/index.ts`. The tests in
`test/exhibits.test.ts` pick it up from there. They check that:

- the pinned plan breaks the broken version with the stated violation, and not the fixed version;
- removing any single fault or operation from the pinned plan makes the violation disappear;
- random plans break the broken version within `budget.broken` runs;
- the fixed version survives `budget.fixed` random plans. This is evidence within that budget, not
  a proof.

Link only to sources you have opened and read.
