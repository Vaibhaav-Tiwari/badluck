# Checking a system

How to go from a scenario to a violation, a small plan and an explanation. What a run does is in
[engine.md](engine.md); the same things on the command line are in [cli.md](cli.md).

Nothing here proves anything. A search that finds nothing says that these runs, of this scenario,
with these checks, had no violation.

## In a test

```ts
import { check } from "badluck";
import { test } from "vitest"; // or "node:test"
import { scenario } from "./ledger.scenario.ts";

test("survives bad luck", () => check(scenario, { runs: 500 }));
```

`node --test` refuses `import` in `.ts` files if `package.json` has `"type": "commonjs"`, as newer versions of
`npm init` write it. That happens before badluck is loaded. Run `npm pkg set type=module`, or name the test
and what it imports `.mts`. Without any `type` it works, with a warning. Vitest needs none of this.

`check` searches, shrinks what it finds, and rejects with a `ViolationError` that tells the story:

```
After a crash of db, at 10.1 ms: "confirmed entries stay" is violated: e3 is gone

What it takes, found in run 1 (without any one of these it does not happen):
  - at 0 ms, alice starts op2: "e3"
  - at 10 ms, the power fails on db, losing what is not synced; it starts again at once

What happened:
     0 ms  alice started op2: "e3"
    10 ms  the power failed on db (crash1); wal had changes that were not synced, and they are gone
    10 ms  db started again
  10.1 ms  alice's op2 finished
  ...
To run exactly this again, use check(scenario, { plan }) with:
const plan = {"version":1,"seed":1, ...};
```

Paste the plan into a test to keep it as a regression test. Faults on messages name them by link, type
and number, so after renaming a message type such a plan may pass for no good reason; keep the search
as well. The error also has the `trace`. The
same `seed` (default 1) makes the same search. Test runners have their own time limits: raise
Vitest's 5 seconds if you ask for many runs.

`check` resolves with `{ runs, undecided }`. If the linearizability checker gave up on every run, or
the `signal` ended the search before the first one, it rejects, because then nothing was checked.

## What can be checked

| In the scenario | Checked                                             | Violation name     |
| --------------- | --------------------------------------------------- | ------------------ |
| `invariants`    | After every event                                   | The invariant's    |
| `eventually`    | Once, after the world healed and `settle` ms passed | The check's        |
| `model`         | Once, at the end, over the client history           | `linearizable`     |
| (always)        | Node and client code must not throw                 | The error's `name` |

A check returns `true`, or a sentence saying what is wrong. It cannot be `async`, and
what it sees is read-only: to sort the history, copy it. A scenario with a
property, a kind of fault or an option that badluck does not know is refused with `invalid-scenario`:
ignoring a misspelled `invariants` would look like a clean search.

A run stops at its first violation. Two violations are "the same" if kind and name agree. For
exceptions, shrinking also compares the line of your code that threw, since most errors have the same
name.

## Linearizability

A history is linearizable if every operation could have taken effect at one instant between its start
and its end, on a single copy of the object. State what that object does as a `model`:

```ts
import { models } from "badluck";

const scenario = { ..., model: models.kv() };
```

| Model                  | Operations (`op.input`)                                                                       | Output of `client`                                    |
| ---------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `register(initial)`    | `{type: "read"}`, `{type: "write", value}`                                                    | `read`: the value                                     |
| `casRegister(initial)` | The same and `{type: "cas", from, to}`                                                        | `cas`: whether it wrote                               |
| `kv()`                 | `{type: "get" \| "delete", key}`, `{type: "put", key, value}`, `{type: "cas", key, from, to}` | `get`: the value or `null`; `cas`: whether it wrote   |
| `log()`                | `{type: "append", value}`, `{type: "read"}`                                                   | `append`: the position or `null`; `read`: all entries |
| `mutex()`              | `{type: "acquire" \| "release", owner}`                                                       | Whether it got, or had, the lock                      |
| `queue()`              | `{type: "enqueue", value}`, `{type: "dequeue"}`                                               | `dequeue`: the value or `null`                        |

Other outputs, such as that of `write`, are ignored. Inputs may have more properties, for example the
node to ask. `mutex` knows no expiry: if a lease runs out and someone else gets the lock while the
first owner has not released it, that is a violation. For your own model see `SequentialModel` in
[`types.ts`](../packages/core/src/types.ts); states must be JSON and are frozen.

**Unfinished operations.** If the client threw `Indeterminate` or `RequestTimeout`, or was still
waiting at the end, the operation may take effect at any time after its start, or never. Do not turn a
timeout into a definite answer such as `false`: the checker would believe it.

**Ties.** If one operation ends at the instant another starts, they count as concurrent.

**Giving up.** Checking is NP-complete. The checker (Wing & Gong's search with Lowe's memoisation)
stops after 50,000 steps per key, and the verdict is `unknown`. That is not a violation and not a pass:
see `trace.stats.linearizability`, and `undecided` in results. Many operations that never finish are
the usual reason. A `key` in the model helps most, as each key is then checked on its own.

**When it fails**, `violation.linearization` has the operation whose response cannot be explained
(`stuck`) and the longest prefix that can, with the state after each operation. There may be other
orders for the prefix. If the budget runs out while looking for the earliest such response, a later one
is reported; it is impossible too.

The checker can be used alone: `checkLinearizability(model, history, { budget })`.

## Searching

```ts
for await (const progress of search(scenario, { seed: 1, maxRuns: 1000 })) {
  if (progress.status === "found") console.log(progress.trace.plan);
}
```

`random` draws a fresh plan for each run. `guided`, the default, does so for the first 10 runs and a
quarter of the later ones. Otherwise it changes a plan that reached something new: adds, removes, moves
or replaces a fault, borrows one from another plan, or changes the seed or the workload. "New" means
an abstract state of a node (from `env.observe`), a combination of them, or three consecutive kinds of
events on one node that no earlier run had. So `observe` what matters, and guidance has more to go by.
Plans never exceed the scenario's `faults` budget.

Before a violation is reported the plan is run again. If the trace differs, the search rejects with
`divergence`. A `signal` with an `aborted` property is looked at between runs. In a browser, search in
a Web Worker.

### Does guidance help?

On the museum, not overall. `pnpm --filter @badluck/cli bench:search` looks for each bug 30 times in both
ways, from different seeds, with up to 10,000 runs each time. All searches found their bug. These are
the runs it took:

| Exhibit                    | Median, random | Median, guided | Mean, random | Mean, guided |
| -------------------------- | -------------: | -------------: | -----------: | -----------: |
| wal-ack-before-fsync       |              2 |              2 |          2.5 |          2.5 |
| rename-without-fsync       |              2 |              2 |          2.3 |          2.3 |
| lock-without-fencing       |            6.5 |            6.5 |          9.2 |         10.8 |
| last-write-wins            |             34 |             40 |         37.8 |         55.5 |
| read-without-write-back    |            484 |            683 |        685.6 |        883.9 |
| truncate-to-high-watermark |            355 |          269.5 |        551.2 |        323.3 |
| two-phase-commit-abort     |           11.5 |           11.5 |         13.3 |         13.9 |
| paxos-forgotten-promise    |            767 |          1,409 |      1,494.8 |      1,585.5 |
| raft-forgotten-vote        |            180 |            186 |        289.6 |        272.1 |
| raft-figure-8              |            729 |          1,031 |      1,268.5 |      1,246.2 |
| raft-stale-read            |           44.5 |           72.5 |         94.8 |        135.9 |
| raft-membership-change     |            786 |          747.5 |      1,170.5 |      1,012.8 |

In total that is 168,603 runs for random plans and 166,341 with guidance: the same. The difference is
larger than chance alone would usually make it on `truncate-to-high-watermark` only, where guidance
was better, and among twelve comparisons one like that is not much. It took longer on `last-write-wins`,
`read-without-write-back` and `raft-stale-read`; 30 trials are too few to tell whether that means anything.

It is meant for bugs behind several steps, each visible in the observed state. An artificial one in
`packages/core/test/search.test.ts`, built to have this property, took five searches 142 runs in total with
guidance and 1,360 without. Three quarters of guided runs start from an earlier plan, so if your bug needs a fresh
one, that is what you pay. `--no-guided`, or `strategy: "random"`, turns it off. Each trial is in
[`packages/cli/benchmarks/search.json`](../packages/cli/benchmarks/search.json).

## Shrinking

`shrink(scenario, trace)` yields ever smaller plans with the same violation, in four phases:

1. **Freeze.** Random latency, loss and duplication become explicit `delay`, `drop` and `duplicate`
   faults, and the plan becomes `calm`. Nothing stays hidden in the seed's network behaviour. The seed
   still determines `env.random()` and what a torn write leaves.
2. **Minimise.** Removes faults and operations, first in large groups, then one by one.
3. **Simplify.** Rounder times, shorter durations, weaker faults. Operations keep their order. Their
   inputs are not changed.
4. **Verify.** Runs the plan without each remaining part. If one is not needed after all, back to 2.
   Message faults name their target by number, such as the 4th `copy` from `a` to `b`. If removing an
   operation changes the numbers, the plan is tried again with the fault on the same message as before.

The last step has `oneMinimal` and `removals`, the outcome for each part. `oneMinimal` is `true` only if
every removal was run and the violation was gone each time. If a removal made the checker give up, or
the run failed for another reason, it is `false`. 1-minimal means that no _single_ part can go. A run
stops at its first violation, so if another check fails first without some part, then that part counts
as needed, and `removals` says `other-violation`. There
may be a smaller plan that removes several at once, or a quite different one.

## Asking "what if"

```ts
const other = await whatIf(scenario, trace, { kind: "drop", message: "a>b#vote#0" });
```

Runs the same plan with a change: `drop`, `delay` or `duplicate` a message, `crash` or `pause` a node,
`add-fault`, `remove-fault`, `remove-op`, or a list of these. Everything before the change happens as
before. A crash at the time of an event comes before that event; add 0.001 ms to let it happen first.
`editPlan` returns the changed plan without running it.

## Explaining

`explain(trace)` returns a sentence and a list of steps, each with the id of its event. It follows the
causes back from the violation and adds the faults that had an effect and the client operations.
`causal` says whether an event could have influenced the violation at all. It cannot say that it did.
For that, shrink first: what is left in the plan was needed. A long story is cut to 25 steps, and
`omitted` says by how much.
