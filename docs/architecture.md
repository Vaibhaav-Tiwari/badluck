# Architecture

Everything rests on one function: `run(scenario, plan)` returns a trace, and the same arguments give the
same trace. Search, shrinking, what-if runs, the debugger and shared links only make plans, run them, and
look at traces.

```
scenario ─┐
          ├─▶ run ─▶ trace ─▶ explain, diagram, debugger
plan ─────┘            │
  ▲                    ▼
  └── search, shrink, what-if
```

[design.md](design.md) is what we set out to build and why. This page is about what is there.

## Packages

| Directory         | Package           | Contents                               | Depends on   |
| ----------------- | ----------------- | -------------------------------------- | ------------ |
| `packages/core`   | `badluck`         | The engine and everything that uses it | nothing      |
| `packages/museum` | `@badluck/museum` | The exhibits                           | core         |
| `packages/cli`    | `@badluck/cli`    | The `badluck` command                  | core, museum |
| `apps/web`        | not published     | The website                            | core, museum |
| `examples`        | not published     | Scenarios outside of the museum        | core         |

Inside the repository, packages export their TypeScript sources, which Node 22.18 and Vite can load. What
is published has compiled JavaScript instead, through `publishConfig` and pnpm.

## `packages/core/src`

| File                                                 | Does                                                                          |
| ---------------------------------------------------- | ----------------------------------------------------------------------------- |
| `types.ts`                                           | The contracts: `Env`, `Scenario`, `Plan`, `Trace`. Start here                 |
| `run.ts`, `simulation.ts`                            | One run: the event queue, nodes, clients, network, faults, checks             |
| `clock.ts`, `disk-image.ts`, `random.ts`, `queue.ts` | What a run is made of                                                         |
| `turns.ts`, `guard.ts`                               | Waiting until user code has nothing left to do; noticing escapes to real time |
| `validate.ts`                                        | Refuses malformed scenarios and plans, which may come from strangers          |
| `hash.ts`, `replay.ts`                               | Fingerprints of traces, and comparing with a second run                       |
| `plan.ts`, `search.ts`, `search-coverage.ts`         | Random plans, and mutating those that led to something new                    |
| `shrink.ts`                                          | Smaller plans with the same violation                                         |
| `linearizability.ts`, `models.ts`                    | The checker and its models                                                    |
| `what-if.ts`, `explain.ts`, `disk-at.ts`             | Asking a trace questions                                                      |
| `check.ts`                                           | All of it in one call, for tests                                              |

[engine.md](engine.md) defines what a run does, [checking.md](checking.md) the rest.

## Decisions that shape the code

- **Identity instead of order.** Each random choice comes from a hash of the seed and the name of what it is
  about: this message, this node. If they came from one stream of random numbers, removing a fault
  would change everything after it, and neither shrinking nor what-if would make sense.
- **Nodes are not killed but cut off.** A promise cannot be cancelled. A crash revokes the `Env` of the old
  incarnation: what it awaits never arrives, and what it does has no effect.
- **A trace that cannot be trusted is not shown.** Runs that touch real time are rejected, and a violation
  is run again before it is reported.
- **Traces are plain JSON.** So they can be saved, sent between threads and opened in a browser.

## `packages/cli`

`main.ts` starts `cli.ts`, which reads arguments and prints. Scenarios run in worker threads (`pool.ts`,
`worker.ts`), so that an infinite loop can be stopped. `load.ts` finds the scenario in a module, and makes
sure that it and the command use the same copy of the engine.

## `apps/web`

A static site without a router or a server: what is shown depends on the part of the address after `#`.

- `src/model` is plain functions on traces: indexing, layout, diffs, parsing, links. Most tests are here.
- `src/draw` paints the diagram on a canvas. The event list says the same in words.
- `src/ui` has the Preact components.
- `src/engine` runs programs. Even the museum's own go through the sandbox: `host.ts` (page) → an iframe
  without origin and network → a worker with `harness.ts`. What comes back is parsed like any other input.

See [SECURITY.md](../SECURITY.md) for what the sandbox is meant to stop.

## Tests

| Kind              | Where                                                    | For example                                                |
| ----------------- | -------------------------------------------------------- | ---------------------------------------------------------- |
| Unit and property | `packages/*/test`, `apps/web/test`                       | Random plans never change how a replay turns out           |
| Against an oracle | `packages/core/test/linearizability-oracle.ts`           | The checker agrees with one that tries every order         |
| Across engines    | `packages/core/test/determinism.test.ts`, `apps/web/e2e` | Node, Bun (if installed) and browsers give the same hashes |
| Documentation     | `examples/readme.test.ts`                                | The output in the README is what the command prints        |
| In browsers       | `apps/web/e2e`                                           | Hostile code from a link reaches nothing                   |
| Exploration       | `apps/web/fuzz`                                          | Closing a what-if restores what was there before           |

There is no formal model of the engine.
