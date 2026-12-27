# Command line

`badluck` from the package `@badluck/cli`. Needs Node 22.18 or later, which runs TypeScript files
without any setup.

```
badluck init                          # writes an example with a bug
badluck run counter.scenario.ts       # finds it
badluck replay badluck-cases/<case>.json
badluck shrink badluck-cases/<case>.json
badluck museum                        # documented bugs
```

## run

`badluck run <file>` searches for a plan that breaks a scenario, shrinks it, prints it and saves it.
The file exports a scenario, as the default or by name. If there are several, choose with `--scenario`.
Instead of a file, `museum:<name>` is the broken version of an exhibit and `museum:<name>:fixed` the
other.

| Option              | Meaning                                                            |
| ------------------- | ------------------------------------------------------------------ |
| `--runs <n>`        | Plans to try. Default 1000, or no limit if `--time` is given       |
| `--time <t>`        | Stop searching after `30s`, `5m`... Shrinking comes on top         |
| `--seed <n>`        | Where to start, default 1. Random plans have the seeds n, n + 1... |
| `--workers <n>`     | Threads, default 1. The runs are divided among them                |
| `--no-guided`       | Only random plans. See [checking.md](checking.md#searching)        |
| `--scenario <name>` | The scenario's `name`                                              |
| `--no-shrink`       | Save the failure as it was found                                   |
| `--out <file>`      | Default `badluck-cases/<scenario>-<hash>.json`                     |

Ctrl-C while shrinking stops only that: the failure is reported and saved as it was found. The same
happens if shrinking fails, for example because a smaller plan leads to an infinite loop.

With one worker the same command does the same thing. With several, the first to find something wins,
which may vary. The seed in the output is that of the winner: use it with one worker, and at least as
many `--runs`, to repeat its search.

A failure looks like this:

```
✗ "confirmed entries stay" is violated
  e3 is gone (at 10.1 ms)

What it takes. Without any one of these it does not happen.
  • at 0 ms, alice starts op2: "e3"
  • at 10 ms, the power fails on db, losing what is not synced; it starts again at once

  ms  alice     db
   0  ┬         │  op2 starts "e3"
   5  │───add──▶│
  10  │         ✗  db crashes (crash1)
  10  │         ○  db restarts
10.1  │◀─added──│
10.1  ┴         │  op2 done
10.1  │         │  ✗ "confirmed entries stay" is violated
```

Time goes down. An arrow is a message at the moment it arrives, or is lost if it ends in `✗`. A dotted
line is a paused node, and no line one that is down. In long runs the diagram shows about 40 rows, those that
matter most and what surrounds them, and says how many it left out. If your code threw, the violation says where:
"thrown at" with file, line and column. "Without any one of these..." is printed only if that was
tried for each part.

## Case files

A case has the whole trace, so it can be looked at without the code. To run it again the code is
needed: the case refers to it by a path relative to the case file. Traces contain the messages, file
contents and logs of your simulated system, so look before you share one.

`badluck replay` runs the plan of a case twice. If the two differ, the scenario depends on something
outside the simulation, which is an error. Otherwise it reports whether the violation is still there,
and whether the run is exactly the saved one. If it is gone, but
some faults of the plan had no effect this time, it lists them: a renamed message, for example, is no
longer lost. If the linearizability checker now gives up, that is not
known, which is an error too.

`badluck shrink` shrinks a case saved with `--no-shrink`, or again after the code changed only in ways
that do not affect the run. It writes `<case>.min.json` unless there is `--out`.

## museum

`badluck museum` lists the exhibits. `badluck museum <name>` tells the story of one and runs its pinned
plan against the broken and the fixed version. The exit code is 0 if they behave as described.

## For scripts

`--json` prints one object: `result` is `violation`, `none` or `error`. A violation comes with `plan`,
`violation`, `oneMinimal`, `removals`, `explanation`, `caseFile` and the `replay` command; the last
two are `null` if the case could not be saved. What the code under test prints goes to stderr.

| Exit code | Meaning                                                                                                     |
| --------- | ----------------------------------------------------------------------------------------------------------- |
| 0         | No violation found within the runs made. Not a proof                                                        |
| 1         | A violation                                                                                                 |
| 2         | Wrong usage, or no trustworthy result: `Date.now()` in simulated code, a run that hangs, nothing checked... |

There are no colours if `NO_COLOR` is set or the output is not a terminal.

## Notes

- **TypeScript** is run by Node, which removes types and does nothing else. Enums, namespaces,
  parameter properties and path aliases do not work, and imports need their file extension. Compile
  first if you need these.
- **Modules.** A `.ts` or `.js` file with `import` or `export` statements is loaded as a module, whatever
  `type` the `package.json` has. Other files stay CommonJS if Node takes them for that.
- **Infinite loops.** Scenarios run in threads of their own. If nothing happens for a minute, the
  command gives up; change that with `--stall`.
- **Which engine.** The project's own copy of `badluck` is used. If it has none, the one that came with
  the command is.
