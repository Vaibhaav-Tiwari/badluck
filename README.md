# badluck

**Bad luck, on demand.** badluck runs your distributed system in one process, on a simulated network,
disk and clock, and tries crashes, delays, partitions and power failures until something breaks. Then it
removes everything that was not needed, and shows the few events that were. The same plan always gives the
same run, so you can replay the failure, step through it, and ask what would have happened if one message had
arrived in time.

![A lock with a time limit, run twice. As it happened, worker1 freezes, its lock expires, and it later overwrites what worker2 wrote. Below, the same run without the freeze: nothing goes wrong](docs/what-if.png)

_A lock that expired too early, and the same run without the pause that caused it. One of [twelve documented bugs](#the-museum) that come with badluck._

## A failure

[`examples/likes.scenario.ts`](examples/likes.scenario.ts) is a "likes" counter on two servers without a
leader. Each counts its own likes, they tell each other their counts, and the larger number wins. A server
confirms a like once it has sent it to the other one, and saves it right after:

```ts
slots[env.id] = (slots[env.id] ?? 0) + 1;
gossip();
// The bug: this node may forget the like. The other one still has it, so where is the harm?
env.send(from, { type: "ok" });
await save();
```

This is the harm:

<!-- output: run examples/likes.scenario.ts -->
```
✗ "every confirmed like is counted" still does not hold at the end
  2 confirmed, but a counts 1 (at 1000 ms)

What it takes. Without any one of these it does not happen.
  • at 199 ms, ann starts op6: "b"
  • at 210 ms, ann starts op7: "b"
  • at 206 ms, b crashes, keeping its disk; it starts again at once
  • the first "like" from ann (op6) to b is held up for 1 ms

   ms  ann        a          b
    ⋮  │          │          │  2 not shown
105.1  │          │──gossip─▶│
105.1  │          │◀─gossip──│
155.1  │          │──gossip─▶│
155.1  │          │◀─gossip──│
  199  ┬          │          │  op6 starts "b"
  205  │────────like────────▶│  delay18
205.1  │          │──gossip─▶│
205.1  │          │◀─gossip──│
  206  │          │          ✗  b crashes (crash1)
  206  │          │          ○  b restarts
  210  ┬          │          │  op7 starts "b"
  210  │          │◀─gossip──│
  210  │◀────────ok──────────│
  210  ┴          │          │  op6 done
  215  │────────like────────▶│
  220  │          │◀─gossip──│
  220  │◀────────ok──────────│
  220  ┴          │          │  op7 done
```

`b` confirms a like and crashes before saving it. It starts again at 0 and counts the next like as its
first. `a` hears "b has 1" twice, and nobody ever notices that there were two. Confirming after `save()`
fixes it.

It took 61 runs and a third of a second to find that. The original failure had more operations, faults and
random delays. "Without any one of these it does not happen" is printed only after trying each of them.

## Try it

You need Node 22.18 or later and [pnpm](https://pnpm.io/installation). The packages are not on npm yet, so
everything but [the website](https://vaibhaav-tiwari.github.io/badluck/) starts from a clone:

```sh
git clone https://github.com/Vaibhaav-Tiwari/badluck
cd badluck
pnpm install

node packages/cli/src/main.ts run examples/likes.scenario.ts    # the failure above
node packages/cli/src/main.ts museum raft-figure-8              # a famous one
pnpm --filter @badluck/web dev                                  # the debugger, served from your clone
```

### Your own code, in five minutes

Pack the clone once, and install the result in your project:

```sh
pnpm tarballs
cd ../my-project
npm install -D ../badluck/tarballs/*.tgz

npx badluck init                       # writes counter.scenario.ts, a small server with a bug
npx badluck run counter.scenario.ts    # finds it
```

Once the packages are published, `npm install -D badluck @badluck/cli` will replace the first three lines.

A scenario has a program for each server, what clients do, which faults to try, and what must hold. The
server from `counter.scenario.ts`:

<!-- from: init -->
```ts
async function counter(env: Env<Message, State>) {
  // This runs at boot and after each restart. Variables are the memory of the node.
  // The file has one "+" for each addition.
  let count = ((await env.disk.read("additions")) ?? "").length;
  env.observe({ count });

  env.onMessage(async (from, msg) => {
    if (msg.type !== "add") return;
    await env.disk.append("additions", "+");
    // The bug: until it is synced, the file may lose its end when the power fails. The fix:
    // await env.disk.fsync("additions");
    count++;
    env.observe({ count });
    env.send(from, { type: "count", value: count });
  });
}
```

It is ordinary async TypeScript, but time, messages and files come from `env`. Put your own logic in place
of this one, and keep it with your tests:

```ts
import { check } from "badluck";
import { test } from "vitest"; // or "node:test"
import scenario from "./counter.scenario.ts";

test("survives bad luck", () => check(scenario, { runs: 500 }));
```

`badluck run` and Vitest take your project as it is. With `node:test`, Node itself refuses `import` in `.ts` files
if `package.json` says `"type": "commonjs"`, which newer versions of `npm init` write. Then run
`npm pkg set type=module`, or name the test and the scenario `.mts`.

Instead of invariants, or in addition, you can say what the system should look like from outside (a register,
a key-value store, a queue...), and have the client history checked for
[linearizability](docs/checking.md#linearizability).

## In the browser

At [vaibhaav-tiwari.github.io/badluck](https://vaibhaav-tiwari.github.io/badluck/) you can,
without installing anything,

- step through a run and see each server's state, and what is on its disk and what only seems to be;
- click a message and drop, delay or duplicate it, or crash a server, and compare the two runs;
- edit the code of an exhibit, search for a failure and watch it shrink;
- share what you see as a link. The code and the plan are in the link, and nothing is sent to a server.
  Code from a link runs only when you press Run, in a [sandbox](SECURITY.md).

## The museum

Twelve documented bugs, each with a broken and a fixed version, a small plan that shows the difference, and
the story in plain words. The programs are small models written for this museum, not the products' own code.

| Exhibit                      | What goes wrong                                         | Source                                                                                                                                                                                                                                                                                                                        |
| ---------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wal-ack-before-fsync`       | Confirmed before the log is on the disk                 | [PostgreSQL: Asynchronous Commit](https://www.postgresql.org/docs/18/wal-async-commit.html)                                                                                                                                                                                                                                   |
| `rename-without-fsync`       | The settings file is empty after a power failure        | [Pillai et al., OSDI 2014](https://www.usenix.org/system/files/conference/osdi14/osdi14-paper-pillai.pdf)                                                                                                                                                                                                                     |
| `lock-without-fencing`       | The lock expires, and two workers write                 | [Kleppmann: How to do distributed locking](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)                                                                                                                                                                                                        |
| `last-write-wins`            | A clock is behind, and a successful write is never seen | [Kingsbury: The trouble with timestamps](https://aphyr.com/posts/299-the-trouble-with-timestamps)                                                                                                                                                                                                                             |
| `read-without-write-back`    | A reader sees the new value, a later one the old value  | [Attiya, Bar-Noy, Dolev](https://groups.csail.mit.edu/tds/papers/Attiya/TM-423.pdf)                                                                                                                                                                                                                                           |
| `truncate-to-high-watermark` | A restarted broker throws away a committed message      | [Kafka: KIP-101](https://cwiki.apache.org/confluence/display/KAFKA/KIP-101+-+Alter+Replication+Protocol+to+use+Leader+Epoch+rather+than+High+Watermark+for+Truncation) and [KIP-279](https://cwiki.apache.org/confluence/display/KAFKA/KIP-279%3A+Fix+log+divergence+between+leader+and+follower+after+fast+leader+fail+over) |
| `two-phase-commit-abort`     | One database gives up after it promised not to          | [Gray: Notes on Data Base Operating Systems](https://jimgray.azurewebsites.net/papers/dbos.pdf)                                                                                                                                                                                                                               |
| `paxos-forgotten-promise`    | An acceptor restarts and forgets a number               | [Lamport: Paxos Made Simple](https://lamport.azurewebsites.net/pubs/paxos-simple.pdf)                                                                                                                                                                                                                                         |
| `raft-forgotten-vote`        | A server votes twice in one term                        | [Ongaro and Ousterhout: Raft](https://raft.github.io/raft.pdf)                                                                                                                                                                                                                                                                |
| `raft-figure-8`              | A committed entry is replaced                           | [Ongaro and Ousterhout: Raft](https://raft.github.io/raft.pdf), figure 8                                                                                                                                                                                                                                                      |
| `raft-stale-read`            | A leader answers after it was replaced                  | [Ongaro: dissertation](https://web.stanford.edu/~ouster/cgi-bin/papers/OngaroPhD.pdf)                                                                                                                                                                                                                                         |
| `raft-membership-change`     | Two safe changes split the cluster                      | [Ongaro on raft-dev, 2015](https://groups.google.com/g/raft-dev/c/t4xj6dJTP6E)                                                                                                                                                                                                                                                |

`node packages/cli/src/main.ts museum <name>` tells one, and `run museum:<name>` lets it be found.

The plans on display are written by hand, after the scenario in each source. Searching and shrinking finds the
same bugs, but found no smaller plan. In 20,000 random plans for each exhibit, no fixed version failed, and
between 13 and 8,105 [broke the broken one](packages/museum/README.md#how-often-random-plans-find-the-bugs).

## How it works

- **A run is a function of its plan.** The plan is a small JSON object: a seed, the clients' operations and
  the faults. The simulator handles one event at a time and jumps over the time in between, so a second of
  simulated time takes milliseconds or less.
- **Searching** tries random plans, and changes to plans that led to a state not seen before. The latter
  is no miracle: in our benchmark it was [not better overall](docs/checking.md#does-guidance-help) than
  random plans alone.
- **Shrinking** first turns random delays into explicit ones, then removes and simplifies as long as the same
  check fails. Each random choice depends on what it is about, not on what came before it, so removing one
  fault does not reshuffle the rest.
- **A failure is run again before you see it.** If the second run differs, you get an error that says so,
  not a story that may be false.

More in [architecture](docs/architecture.md), [the engine's semantics](docs/engine.md),
[checking](docs/checking.md) and [the command line](docs/cli.md).

## Limits

- **"No violation found" is not a proof.** It says that these runs, of this scenario, with these checks,
  found nothing.
- **Your code must be written against `Env`.** Programs that use `node:net`, `node:fs` or a database driver do
  not run in it, and there is no adapter yet that runs `Env` code on a real network. What you test is the
  protocol, not the deployment.
- **Module-level variables are shared** by all simulated servers and survive their crashes. Keep state
  inside the server's function.
- **One thread.** Races between threads, or between two microtasks of one step, are not explored. Searches
  can use several workers, each run cannot.
- **The simulation is a model.** Its disks lose unsynced data and tear writes, but do not corrupt what was
  synced. Its servers crash, stall and have wrong clocks, but do not lie.
- Using `Date.now()`, `Math.random()`, `fetch` and the like in simulated code is reported as an error. Not
  every escape can be [noticed](docs/engine.md#what-is-not-detected).
- Version 0.1: the API may change.

## Prior art

None of the ideas here are new.

- [FoundationDB](https://apple.github.io/foundationdb/testing.html) is developed in a deterministic
  simulation, and made the approach known. [TigerBeetle](https://github.com/tigerbeetle/tigerbeetle) tests
  its database that way too. [Antithesis](https://antithesis.com) does it for unmodified software, which
  badluck cannot.
- [Jepsen](https://jepsen.io) tests real databases on real networks, and its reports inspired much of the
  museum. The linearizability checker follows Wing and Gong with Lowe's improvements, as do
  [Knossos](https://github.com/jepsen-io/knossos) and
  [Porcupine](https://github.com/anishathalye/porcupine).
- In TypeScript, [chronos](https://github.com/sx4im/chronos) simulates networks from a seed, with a trace
  viewer and a Vitest adapter, and its code can also run on a real transport.
  [determined](https://github.com/glideapps/determined) explores the order of concurrent tasks. If your bug
  is in how tasks interleave within one process, look there.
- [Oddity](https://github.com/uwplse/oddity) is a graphical, time-travelling debugger for distributed systems,
  and [ShiViz](https://bestchai.bitbucket.io/shiviz/) draws space-time diagrams from logs of real ones.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). An exhibit about a documented bug we do not have yet is especially
welcome. MIT licence.
