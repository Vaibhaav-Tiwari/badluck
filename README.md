# badluck

[![Check](https://github.com/Vaibhaav-Tiwari/badluck/actions/workflows/check.yml/badge.svg)](https://github.com/Vaibhaav-Tiwari/badluck/actions/workflows/check.yml)
**[Watch it go wrong in your browser](https://vaibhaav-tiwari.github.io/badluck/)** · [MIT licence](LICENSE)

Two servers share a file, and only the one that holds the lock may write. One of them takes the lock and falls
asleep; a long garbage collection will do. The lock has a time limit, so after a while the other server gets it,
adds what Bob sent, a bird, and tells Bob: saved. Then the first one wakes up and writes back its old copy, which
has no bird. badluck is a simulator for distributed systems, and it goes looking for afternoons like this one.

<p align="center"><a href="https://vaibhaav-tiwari.github.io/badluck/">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/hero-still.png">
    <img src="docs/hero.gif" width="800" alt="A cartoon of two servers with eyes, a file on an easel, and a key. Alice sends a boat, Bob a bird. One server gets the key and falls asleep in a red nightcap. The key runs out and the other server gets it, and puts the bird on the file. The first one wakes up and puts its old copy over it. Bob is told: saved. The bird is gone.">
  </picture>
</a></p>

Nothing crashed, and the tests pass, because in the tests nobody falls asleep.

You write the servers in TypeScript, against a small interface for messages, timers and files. badluck runs all
of them in one process and freezes them, crashes them, delays their messages and cuts their power until a rule
of yours is broken. Then it shrinks the failure to the few events it takes. Every run can be repeated exactly, so
you can step through it, and ask what would have happened without the nap. Servers that you already have will not
run in it.

**[See this bug on the website](https://vaibhaav-tiwari.github.io/badluck/#/museum/lock-without-fencing)**, step by step,
with nothing to install. Or read on: [what a failure looks like](#a-failure) · [try it](#try-it) ·
[twelve documented bugs](#the-museum) · [limits](#limits)

## A failure

The bug in the cartoon is a [documented one](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html),
and badluck comes with a small model of it. This command goes looking:

```sh
node packages/cli/src/main.ts run museum:lock-without-fencing
```

On run 60 Bob loses something. It is a different run from the cartoon's: the one who sleeps is `worker2`, and the
bird goes by the name of `item2`.

<!-- output: run museum:lock-without-fencing -->
```
✗ "confirmed items stay in the file" is violated
  bob was told that item2 was added, but another worker overwrote it (at 305 ms)

What it takes. Without any one of these it does not happen.
  • at 70 ms, bob starts op1: {"worker":"worker2","item":"item5"}
  • at 200 ms, bob starts op5: {"worker":"worker1","item":"item2"}
  • at 100 ms, worker2 freezes for 200 ms

 ms  bob          lock         storage      worker1      worker2
 70  ┬            │            │            │            │  op1 starts {"worker":"worker2","item":"…
 75  │────────────────────────add───────────────────────▶│
 80  │            │◀──────────────acquire────────────────│
 85  │            │───────────────granted───────────────▶│
 90  │            │            │◀─────────read───────────│
 95  │            │            │────────contents────────▶│
100  │            │            │            │            ◌  worker2 freezes (pause2)
200  ┬            │            │            │            ┆  op5 starts {"worker":"worker1","item":"…
205  │─────────────────add─────────────────▶│            ┆
210  │            │◀────────acquire─────────│            ┆
215  │            │─────────granted────────▶│            ┆
220  │            │            │◀───read────│            ┆
225  │            │            │──contents─▶│            ┆
240  │            │            │◀──write────│            ┆
245  │            │            │───saved───▶│            ┆
250  │            │◀────────release─────────│            ┆
250  │◀───────────────result────────────────│            ┆
250  ┴            │            │            │            ┆  op5 done → true
300  │            │            │            │            ○  worker2 wakes up
305  │            │            │◀─────────write──────────│
305  │            │            │            │            │  ✗ "confirmed items stay in the file" is…
```

Time goes down, and the dotted line is the nap. `worker2` reads the file, freezes at 100 ms with the old contents in
memory, and writes them back 200 ms later. In between, `worker1` had added `item2` and Bob had his answer.

The run that first broke had 31 requests, delays and freezes in it. badluck kept taking some away for as long as
the same rule was broken, and three were left. Each of those was then taken away once more, and without it
nothing went wrong. Alice had requests in that run too. Bob loses his bird with or without her.

<p align="center"><a href="https://vaibhaav-tiwari.github.io/badluck/#/playground/lock-without-fencing">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/site-shrunk-dark.png">
    <img src="docs/site-shrunk-light.png" width="390" alt="The website after a search. It says: 3 of 31 things mattered. A freeze of worker2 and two requests from bob are left. Eleven of the others are shown, crossed out: small delays of single messages.">
  </picture>
</a></p>

This picture is from the website. Press Search [in the playground](https://vaibhaav-tiwari.github.io/badluck/#/playground/lock-without-fencing)
and your browser finds the same run as the command line, with the same hash of its trace, `2576aa1751dca279`.

There you can also undo a freeze, lose a message or crash a server, and compare. Below is the museum's own plan
for this bug, written by hand: `worker1` freezes at 30 ms and Bob's item is lost. Under it is the same run
without the freeze.

<p align="center"><a href="https://vaibhaav-tiwari.github.io/badluck/#/museum/lock-without-fencing">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/site-what-if-dark.png">
    <img src="docs/site-what-if-light.png" alt="The website comparing two runs as diagrams, one above the other. As it happened: worker1 freezes at 30 ms, and at 205 ms it overwrites the item that bob was told was added. What if, without the freeze: no check failed.">
  </picture>
</a></p>

## Try it

### In the browser

[vaibhaav-tiwari.github.io/badluck](https://vaibhaav-tiwari.github.io/badluck/) has the whole museum.

- Step through a run and see each server's state, and what is on its disk and what only seems to be.
- Click a message and drop, delay or duplicate it. Crash the server of your choice.
- Edit the code of an exhibit, search for a failure and watch it shrink.
- Share what you see as a link. The code and the plan are in the link, and nothing is sent to a server.
  Code from a link runs only when you press Run, in a [sandbox](SECURITY.md).

### On your machine

You need Node 22.18 or later and [pnpm](https://pnpm.io/installation). The packages are not on npm yet, so this
starts from a clone:

```sh
git clone https://github.com/Vaibhaav-Tiwari/badluck
cd badluck
pnpm install

node packages/cli/src/main.ts run museum:lock-without-fencing   # the failure above
node packages/cli/src/main.ts museum raft-figure-8              # a famous one, with its story
node packages/cli/src/main.ts run examples/likes.scenario.ts    # two servers counting likes
```

### On your own code

The catch first: badluck cannot run the servers you already have. A server has to be written against
`Env`, its interface for messages, timers and files, and nothing yet runs such code on a real network. Today it
is for the protocol at the heart of a system, written down as a program of its own.

Pack the clone once, and install the result in your project:

```sh
pnpm tarballs
cd ../my-project
npm install -D ../badluck/tarballs/*.tgz

npx badluck init                       # writes counter.scenario.ts, a small server with a bug
npx badluck run counter.scenario.ts    # finds it
```

Once the packages are published, `npm install -D badluck @badluck/cli` will replace the first three lines.

This is the server in `counter.scenario.ts`:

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

The rest of the file says what clients do, which bad luck to try, and what must hold:

<!-- from: init, the rest -->
```ts
const scenario: Scenario<Message, null, number, State> = {
  name: "counter",
  nodes: { server: counter },

  // What one client operation does. A timeout means that nobody knows whether it took effect.
  client: async (env) => {
    const reply = await env.request("server", { type: "add" }, { timeout: 100 });
    return reply.type === "count" ? reply.value : 0;
  },
  workload: (gen) => gen.ops({ count: 5, clients: ["alice", "bob"], input: () => null }),

  // The bad luck to try: up to two crashes, and messages that take 5 to 25 ms.
  faults: { crash: { max: 2, restartAfter: [5, 50] } },
  network: { base: 5, jitter: 20 },
  duration: 300,

  // Checked after every event.
  invariants: {
    "confirmed additions are counted": ({ nodes, history }) => {
      const state = nodes.server!.state;
      if (state === null) return true; // It is down, or still reading its file.
      const confirmed = history.filter((op) => op.status === "ok").length;
      return state.count >= confirmed || `${confirmed} confirmed, but the count is ${state.count}`;
    },
  },
};
```

Put your own logic in place of this one, and keep it with your tests:

```ts
import { check } from "badluck";
import { test } from "vitest"; // or "node:test"
import scenario from "./counter.scenario.ts";

test("survives bad luck", () => check(scenario, { runs: 500 }));
```

`badluck run` and Vitest take your project as it is. With `node:test`, Node itself refuses `import` in `.ts` files
if `package.json` says `"type": "commonjs"`, which newer versions of `npm init` write. Then run
`npm pkg set type=module`, or name the test and the scenario `.mts`.

<details>
<summary>A second example: two servers count likes, and one is forgotten</summary>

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

This is the harm. It took 61 runs to find.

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

</details>

## What it can do

- **Bad luck.** Servers crash, freeze and have wrong clocks. Messages are lost, late or delivered
  twice, and the network splits. A crash can spare the disk, lose what was not synced, or tear a write in half.
- **Rules.** You say what must hold at every step or at the end. You can also say what the system should look
  like from outside (a register, a key-value store, a queue...) and have the client history checked for
  [linearizability](docs/checking.md#linearizability).
- **Shrinking.** "Without any one of these it does not happen" is printed only after trying each of them.
- **Replay.** The same plan gives the same trace in Node, Bun and browsers. Failures are saved as a file
  that you can run again after the fix.
- **Speed.** 10,000 runs of the repaired lock took 2.4 seconds on a laptop, and 1,000 runs of a Raft cluster 2.8.
- **Your tools.** There is a [command line](docs/cli.md) with `--json` for scripts, and `check()` for Vitest and `node:test`.

## The museum

Twelve documented bugs from papers, mailing lists and the manuals of databases. Each has a broken and a fixed
version, a small plan that shows the difference, and the story in plain words. The programs are small models
written for this museum, not the products' own code. Every link opens the bug, ready to be played with.

<p align="center"><a href="https://vaibhaav-tiwari.github.io/badluck/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/site-museum-dark.png">
    <img src="docs/site-museum-light.png" alt="Three rooms of the museum on the website, each in its own colour: Disks, Time and Replication. Each has two bugs, with a small diagram of the run that breaks.">
  </picture>
</a></p>

**Disks**

- [Acknowledged before fsync](https://vaibhaav-tiwari.github.io/badluck/#/museum/wal-ack-before-fsync) (`wal-ack-before-fsync`). The log was written before the client got its
  answer, but it had only got as far as memory. After
  [PostgreSQL: Asynchronous Commit](https://www.postgresql.org/docs/18/wal-async-commit.html).
- [The empty settings file](https://vaibhaav-tiwari.github.io/badluck/#/museum/rename-without-fsync) (`rename-without-fsync`). Write a new file, rename it over the old one. That
  is atomic, and after a power failure the file has the right name and nothing in it. After
  [Pillai et al., OSDI 2014](https://www.usenix.org/system/files/conference/osdi14/osdi14-paper-pillai.pdf).

**Time**

- [The lock that ran out](https://vaibhaav-tiwari.github.io/badluck/#/museum/lock-without-fencing) (`lock-without-fencing`). The one in the cartoon. After
  [Kleppmann: How to do distributed locking](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html).
- [The write from the past](https://vaibhaav-tiwari.github.io/badluck/#/museum/last-write-wins) (`last-write-wins`). One server's clock is 100 ms fast. The next write comes
  through a server whose clock is right, so it looks old. Every replica confirms it and drops it. After
  [Kingsbury: The trouble with timestamps](https://aphyr.com/posts/299-the-trouble-with-timestamps).

**Replication**

- [The value that came and went](https://vaibhaav-tiwari.github.io/badluck/#/museum/read-without-write-back) (`read-without-write-back`). One client reads the new value.
  Afterwards, another client reads the old one. After
  [Attiya, Bar-Noy, Dolev](https://groups.csail.mit.edu/tds/papers/Attiya/TM-423.pdf).
- [Truncated too far](https://vaibhaav-tiwari.github.io/badluck/#/museum/truncate-to-high-watermark) (`truncate-to-high-watermark`). Both brokers had the message. Then one restarted,
  and threw its copy away to be safe. After Kafka's
  [KIP-101](https://cwiki.apache.org/confluence/display/KAFKA/KIP-101+-+Alter+Replication+Protocol+to+use+Leader+Epoch+rather+than+High+Watermark+for+Truncation)
  and [KIP-279](https://cwiki.apache.org/confluence/display/KAFKA/KIP-279%3A+Fix+log+divergence+between+leader+and+follower+after+fast+leader+fail+over).

**Agreement**

- [A promise is a promise](https://vaibhaav-tiwari.github.io/badluck/#/museum/two-phase-commit-abort) (`two-phase-commit-abort`). A database votes yes, hears nothing for a while,
  and gives up, so the
  payment goes through and the item is never reserved. After
  [Gray: Notes on Data Base Operating Systems](https://jimgray.azurewebsites.net/papers/dbos.pdf).
- [The forgotten promise](https://vaibhaav-tiwari.github.io/badluck/#/museum/paxos-forgotten-promise) (`paxos-forgotten-promise`). An acceptor restarts and forgets one number, and
  three servers agree on two different values. After
  [Lamport: Paxos Made Simple](https://lamport.azurewebsites.net/pubs/paxos-simple.pdf).

**Raft**

- [Two leaders in one term](https://vaibhaav-tiwari.github.io/badluck/#/museum/raft-forgotten-vote) (`raft-forgotten-vote`). A server votes, restarts, and votes again for
  somebody else. After [Ongaro and Ousterhout: Raft](https://raft.github.io/raft.pdf).
- [Figure 8](https://vaibhaav-tiwari.github.io/badluck/#/museum/raft-figure-8) (`raft-figure-8`). An entry is on a majority of the servers and counts as final. Then a
  new leader replaces it. After figure 8 of [the same paper](https://raft.github.io/raft.pdf), hence the name.
- [The leader who had been replaced](https://vaibhaav-tiwari.github.io/badluck/#/museum/raft-stale-read) (`raft-stale-read`). The others have elected somebody new. They
  cannot reach the old leader to say so, and it goes on answering questions. After
  [Ongaro's dissertation](https://web.stanford.edu/~ouster/cgi-bin/papers/OngaroPhD.pdf).
- [The bug in the dissertation](https://vaibhaav-tiwari.github.io/badluck/#/museum/raft-membership-change) (`raft-membership-change`). Two changes, each safe on its own, split the
  cluster in two. The method had been published with a safety argument. After
  [Ongaro on raft-dev, 2015](https://groups.google.com/g/raft-dev/c/t4xj6dJTP6E).

On the command line, `museum <slug>` tells the story and `run museum:<slug>` goes looking for the bug.

### How much bad luck does it take?

We gave the broken version of each exhibit 20,000 random plans. This is how many of them broke Raft and Paxos:

| Exhibit                   | Of 20,000 |
| ------------------------- | --------: |
| `raft-membership-change`  |        13 |
| `paxos-forgotten-promise` |        16 |
| `raft-figure-8`           |        18 |
| `raft-forgotten-vote`     |        62 |
| `raft-stale-read`         |       225 |

Answering before `fsync`, at the other end, broke 8,105 times. No fixed version failed, which is evidence for
these plans and no more. The scenarios were tuned so that each bug turns up in a reasonable time, so the numbers
say nothing about how likely a bug is in a real system.
[All twelve, and how they were counted](packages/museum/README.md#how-often-random-plans-find-the-bugs).

The plans on display are written by hand, after the scenario in each source. Searching and shrinking finds the
same bugs, but found no smaller plan.

## How it works

- **A run is a function of its plan.** The plan is a small JSON object: a seed, the clients' operations and
  the faults. The simulator handles one event at a time and jumps over the time in between, so a second of
  simulated time takes milliseconds or less.
- **Searching** tries random plans, and variations of plans that led to a state not seen before. In our
  benchmark the variations [did not help overall](docs/checking.md#does-guidance-help).
- **Shrinking** first turns random delays into explicit ones, then removes and simplifies as long as the same
  check fails. Each random choice depends on what it is about, not on what came before it, so removing one
  fault does not reshuffle the rest.
- **A failure is run again before you see it.** If the second run differs, you get an error that says so.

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
  synced. Its servers crash, stall and have wrong clocks, but do not lie:
  there are no Byzantine faults.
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
welcome.

The cartoon is cut from a [film of 75 seconds](video/README.md), which is drawn by code from the trace of a real
run. You can render it yourself, with music. MIT licence.
