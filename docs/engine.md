# Engine semantics

What `run(scenario, plan)` does, exactly. The types are documented in
[`packages/core/src/types.ts`](../packages/core/src/types.ts).

## Time and order

Time is counted in whole microseconds internally and shown in milliseconds. Nothing takes time
except latencies, timers and disk operations: code runs in zero simulated time.

The engine keeps a queue ordered by `(time, sequence number)`. One **step** is:

1. Take the first entry and do what it says, for example call a message handler.
2. Let all microtasks finish, so every `await` that can continue has continued.
3. If user code threw, stop with an `exception` violation. Otherwise evaluate every invariant, and
   stop at the first that does not return `true`.

After the last step come the `eventually` checks and then, if the scenario has a `model`, the
linearizability of the client history. `trace.stats.linearizability` has the verdict. `unknown` means
that the checker gave up, and is not a violation; see [checking.md](checking.md#linearizability).

Entries for the same instant run in this order: boots by node name, timed faults in plan order,
healing, operations in plan order, then everything created during the run in order of creation.
The end of the run comes after everything else at its instant.

A run has two phases. Faults happen before `duration`. At `duration` the world **heals**, and the
run continues for `settle` ms before `eventually` is checked. Healing means:

- partitions and pauses end, and clocks stop drifting (jumps are not undone);
- crashed nodes with a pending restart boot at once; `restartAfter: null` stays down;
- random latency, loss and duplication stop, and message faults no longer apply to messages sent
  from then on. A message delayed earlier still arrives late.

Faults that had no effect are listed in `trace.stats.unusedFaults`.

## Clocks

Each machine has one oscillator. `drift` makes it run fast or slow, which affects `now()`,
`monotonic()` and timers set from then on, but not timers already running. `jump` moves only
`now()`. Clock errors belong to the machine and survive a restart; `monotonic()` starts again at 0.

`now()` is in whole milliseconds and starts at 0, so without clock faults it equals simulated time.
Clients have perfect clocks.

## Network

A message is copied when it is sent, and each delivery gets its own copy. Only JSON values can be
sent; anything else throws a `TypeError` in the sender. Fields set to `undefined` are left out.

Latency is `base` plus up to `jitter`. There is no ordering guarantee, even on one link. Each
random choice about a message is computed from the seed and the message's key,
`from>to#tag#n`. The key counts messages on that link with that tag, so a change elsewhere does not
affect it. A change to what a node sends does affect the numbering of its later messages on the
same link with the same tag.

A message is dropped, in this order of precedence, by a `drop` fault, by a partition active when it
is sent, by random loss, by a partition active when it arrives, or because the receiver is down or
has no message handler. Messages sent before a crash of the sender are still delivered. A message
that arrives after a restart goes to the new incarnation.

`delay` faults on one message add up. Each `duplicate` fault adds one copy. A partition affects
only names it lists; clients can be listed too.

### Clients

An operation runs `scenario.client` once. It sends from an address of its own, `alice/op3`, and
each `request` uses a fresh one, `alice/op3/1`. That is the `from` a server sees. A server answers by
sending to `from`, now or later, or by passing the address to another node that answers instead. An
answer to a request that already timed out is dropped and cannot be taken for the answer to the
next one. When the operation returns or throws, its remaining timers and requests are dead.

- Returning a value records status `ok` with that output.
- Throwing `Indeterminate` or `RequestTimeout`, or not finishing, records status `unknown`: the
  operation may have taken effect, may still do so, or never will.
- Any other error is an `exception` violation.

## Crashes and pauses

A JavaScript promise cannot be cancelled, so a crash works by making the old incarnation powerless.
Its sleeps, disk operations and timers never complete. If its code is resumed by something else, for
example a promise shared through a module-level variable, then every call on its `Env` does nothing,
returned promises stay pending, its clocks stand still, and errors it throws are ignored.

A paused node does not run. Messages, timers and finished disk operations wait and are handled in
order when it resumes. Clocks go on. A sync already issued still reaches the disk, because the
kernel is not paused. If the node crashes while paused, waiting messages are dropped.

## Disk

File contents and the directory (which names exist and what they point to) each have a buffered
and a durable side. Reads see the buffered side.

- `write`, `append`, `rename` and `remove` change the buffered side when called. The promise
  resolves after `disk.op` ms.
- `fsync(path)` makes the contents durable, and `syncDir()` the directory. Both take effect when
  they complete, after `disk.sync` ms, and cover only what was issued before they were called.
- The first `fsync` of a file whose name is not durable yet also makes all earlier directory changes
  durable. Journaling file systems such as ext4 behave like this in practice, although POSIX does
  not promise it. **This hides one bug**: forgetting `syncDir` after creating a file.
- A rename is one atomic change.

What a crash leaves depends on its `disk` mode:

| Mode            | Models                             | Effect                                                        |
| --------------- | ---------------------------------- | ------------------------------------------------------------- |
| `keep`          | The process died                   | Nothing is lost, and nothing becomes durable                  |
| `lose-unsynced` | The power failed                   | Only the durable side is left                                 |
| `torn`          | The power failed during write-back | The durable side, plus some of the buffered changes, as below |

In `torn` mode some number of the pending directory changes survive, oldest first. For each file
some number of the pending changes to its contents survive, oldest first, and then part of the next
one: a prefix of the appended text, or, for `write`, a file holding only a prefix of the new text.

It follows that data covered by a completed `fsync` survives every crash, as long as it was only
appended to since. Overwriting a file in place can lose the old contents, which is why programs
write a temporary file and rename it. Renaming a file that was never synced can leave an empty file.

Not modelled: bit rot, write errors, a full disk, out-of-order write-back within a file or
directory, and fsync failures. Text is cut between UTF-16 code units, not bytes.

`diskAt(trace, node, event)` rebuilds both sides from a trace.

## Trace and hash

Each event has a `cause` (the send behind a delivery, the crash behind a boot; for things code does,
the event it was handling) and `prev`, the previous event in the same lane. Together they give the
causal past of any event.

A `send` event records the total `latency`, and the `duplicate` event that of the extra copy. To
turn a `seeded` run into a `calm` one, turn each difference from the base latency into a `delay`
fault, each random loss into `drop` and each random copy into `duplicate`. Nothing else depends on
`jitter`: disk latencies are constant, and node randomness and torn writes depend only on the seed.

The hash covers events, history and violation. It leaves out the plan and the messages of thrown
errors, which JavaScript engines word differently. It is not cryptographic.

## What is detected

The run rejects with a `BadluckError`, and gives no trace, when a trace could not be trusted:

- `escape`: simulated code called `Date.now()`, `new Date()`, `performance.now()`,
  `process.hrtime()`, `Math.random()`, `crypto.randomUUID()`, `crypto.getRandomValues()`, a real
  timer, `AbortSignal.timeout()`, `fetch`, `WebSocket`, `XMLHttpRequest` or `EventSource`, even if it caught the error.
- `escape`: simulated code used its `Env` after waiting for something real, such as a file.
- `runaway`: more than `maxEvents` trace events, 10,000 entries without time advancing, or 1,000,000
  `Env` calls in one step.
- `unhandled-rejection`: a promise rejected and nothing handled it.
- `scenario-threw`, `nested-run`, `invalid-plan`, `invalid-scenario`.

`replay` runs a trace's plan again and rejects with `divergence` if the hash differs.

Globals are replaced only while simulated code runs. In Node and Bun no other code of the process
runs in between, so it never sees the replacements. In a browser other tasks may, so run
simulations in a Web Worker. Overlapping calls to `run` are executed one after the other.

## What is not detected

- **Shared memory.** Module-level variables and objects captured by several nodes are shared, and
  live through crashes. If they last from one run to the next, `replay` usually notices.
- **Real I/O that finishes after the run.** A simulation is often over in milliseconds. Code waiting
  for a real file then simply looks stuck.
- **References taken before the run**, such as `const now = Date.now` at the top of a module or
  imports from `node:timers` and `node:crypto`.
- **Other sources of variation**: time zone, locale, `Intl`, environment variables, `WeakRef`, the
  wording of engine errors, and `Math` functions such as `Math.sin`, whose last digit may differ
  between engines.
- **Infinite loops that never touch `Env`**, such as `while (true) {}` or `for (;;) await null`. They
  hang the process. To be able to stop them, run the simulation in a worker.
- **Races between two microtasks of one step.** They always run in the same order.

## Differences from the design

- Handlers and `send` use addresses for clients, as described above, so that answers can be
  matched to requests without a separate reply function.
- `ClientEnv` has no `disk`, `observe`, `incarnation` or `onMessage`. Clients do not crash.
- `Scenario` has `settle` and `disk`, and type parameters for messages, inputs, outputs and state.
- Invariants also see `world.events`, for properties about the past.
- `SequentialModel.step` receives the output and judges it, so that a model may allow several.
- Disk operations have constant latency, because a plan has no fault that could reproduce a
  random one.
- `makePlan` needs the keys of existing messages to produce message faults. Before the first run
  nobody knows which messages there will be.
- The command line has no `open`. Drop a saved case on
  [the website](https://vaibhaav-tiwari.github.io/badluck/) instead.
- `drift` also affects `monotonic()` and timers, as a bad oscillator would.

## Performance

`pnpm bench` runs five nodes exchanging heartbeats. The hash is computed when first read, because
it costs more than the run itself.
