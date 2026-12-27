# badluck: design

> Bad luck, on demand. Run a distributed system in one process, find the rare schedule that breaks it, shrink it to the few events that matter, and scrub through it in a browser.

Date: 2026-12-27. Status: approved for build. The project owner delegated product and technical choices; every choice below is ours, not theirs.

## Why

Distributed bugs need a rare coincidence: a crash between two writes, a delayed packet, a clock jump. Tests rarely hit the coincidence, and when production does, it cannot be reproduced. Deterministic simulation testing (FoundationDB, TigerBeetle, Antithesis) fixes that, but in TypeScript there is no maintained tool that covers disks, clocks, history checking and explanation. The nearest prior art is `chronos` (archived: network faults, seeds, trace viewer), `determined` (task scheduling) and `oddity` (visual debugger, old). Credit them in the docs; do not claim to be first at anything.

What makes badluck worth a stranger's attention:

1. **It explains.** A failure is reduced to a 1-minimal list of misfortunes: remove any one and the bug disappears. Random network jitter is converted to explicit faults first, so nothing is hidden in a seed.
2. **You can argue with it.** In the debugger, click a message, drop or delay it, and the universe re-runs from there. "What if this packet had arrived?" is answered by running it.
3. **It has a museum.** Real, documented protocol bugs (Raft membership change, Redlock without fencing, Kafka high-watermark truncation...), each with broken and fixed code, runnable and editable in the browser with nothing installed.

## Goals

- Library + CLI + static website from one TypeScript monorepo. The engine is environment-neutral: same code and _same trace hash_ in Node, Bun and browsers.
- User code is ordinary async TypeScript against an injected `Env`.
- `run(scenario, plan)` is a pure function. Everything else (search, shrink, what-if, debugger, share links) is built on that.
- Useful to someone testing their own code within five minutes of reading the README.

## Non-goals

- Running unmodified programs that use `node:net` or `node:fs`. No syscall interception. Say so plainly.
- Proving correctness. A clean search means "no violation found within these bounds". Never write "verified", "proven" or "guaranteed" about user systems.
- Real I/O adapters for production (may be future work).

## Anti-goals

- A demo that only looks good. Every number and claim in the README must come from a command in the repo.
- Hidden nondeterminism. If replay diverges we say so loudly and never show a misleading trace.

## Architecture

pnpm workspace, TypeScript strict, ESM only, Node >= 22.

| Package                                        | Purpose                                       | Runtime deps |
| ---------------------------------------------- | --------------------------------------------- | ------------ |
| `packages/core` (`badluck`)                    | engine, plan, trace, checkers, search, shrink | none         |
| `packages/cli` (`@badluck/cli`, bin `badluck`) | run, replay, shrink, open, museum             | minimal      |
| `packages/museum` (`@badluck/museum`)          | exhibits                                      | core         |
| `apps/web`                                     | debugger, playground, museum site (static)    | UI libs      |

### Core contracts (stable; other workers build against them)

```ts
type NodeId = string;

interface Env<M = unknown> {
  readonly id: NodeId;
  readonly nodes: readonly NodeId[];     // server nodes, sorted
  readonly incarnation: number;          // 0 on first boot, +1 per restart
  now(): number;                         // wall clock of THIS node (skew + jumps)
  monotonic(): number;                   // since boot; unaffected by jumps
  random(): number;                      // seeded, per node
  sleep(ms: number): Promise<void>;
  setTimer(ms: number, fn: () => void | Promise<void>): { cancel(): void };
  send(to: NodeId, msg: M): void;        // fire-and-forget, cloned at send time
  onMessage(fn: (from: NodeId, msg: M) => void | Promise<void>): void;
  disk: Disk;
  observe(state: Json): void;            // publishes state to invariants and debugger
  log(text: string, data?: Json): void;
}

interface Disk {                         // every op is async and takes simulated time
  read(path): Promise<string | null>;
  write(path, data): Promise<void>;      // buffered until fsync
  append(path, data): Promise<void>;     // buffered until fsync
  fsync(path): Promise<void>;
  rename(from, to): Promise<void>;       // atomic, but durable only after syncDir()
  remove(path): Promise<void>;
  list(): Promise<string[]>;
  syncDir(): Promise<void>;
}

interface Op { id: string; client: string; at: number; input: Json }

interface Plan {                         // ALL nondeterminism, as JSON data
  version: 1;
  seed: number;
  ops: Op[];
  faults: Fault[];
  jitter: "seeded" | "calm";            // calm = every message takes the base latency
}

type Fault = { id: string } & (
  | { kind: "crash"; node; at; restartAfter: number | null; disk: "keep" | "lose-unsynced" | "torn" }
  | { kind: "pause"; node; at; duration }             // GC pause / VM freeze: timers and messages queue up
  | { kind: "partition"; at; duration; groups: NodeId[][] }   // plus oneWay?: {from, to}
  | { kind: "clock"; node; at; jump: number; drift?: number }
  | { kind: "drop" | "delay" | "duplicate"; message: MessageKey; by?: number }
);

// Stable across small plan edits: counts sends per link and message tag, not globally.
type MessageKey = string; // `${from}>${to}#${tag}#${nthOnThisLinkWithThisTag}`

interface Scenario {
  name: string; description?: string;
  nodes: Record<NodeId, (env: Env) => void | Promise<void>>;
  client: (env: ClientEnv, op: Op) => Promise<Json>;  // ClientEnv = Env plus request(to, msg, {timeout})
  workload: (gen: Gen) => Op[];          // seeded generator
  faults: FaultBudget;                   // which kinds, how many, time window
  duration: number;                      // simulated ms
  network?: { base: number; jitter: number; loss?: number; duplicate?: number };
  tag?: (msg) => string;                 // label for messages, default msg.type
  invariants?: Record<string, (world: World) => true | string>;   // after each event
  eventually?: Record<string, (world: World) => true | string>;   // at the end, after faults heal
  model?: SequentialModel;               // linearizability over the client history
}

interface Trace { version: 1; scenario; plan: Plan; events: TraceEvent[]; history: HistoryEntry[];
                  violation: Violation | null; hash: string; stats }
interface TraceEvent { id: number; t: number; node: NodeId | null; kind: ...;
                  cause: number | null;  // send -> deliver, set -> fire, crash -> restart
                  prev: number | null;   // previous event on this node
                  ...payload }

run(scenario, plan): Promise<Trace>
search(scenario, options): AsyncIterable<Progress>   // seeds + coverage guidance
shrink(scenario, trace, options): AsyncIterable<ShrinkStep>
whatIf(scenario, trace, edit): Promise<Trace>
explain(trace): Explanation            // causal past of the violation, in sentences
```

Names may be refined by the foundation worker when implementation shows a better shape; the concepts may not be dropped.

### Semantics that must be right

- **One event at a time.** Pop the earliest event `(t, seq)`, run its handler, drain microtasks to quiescence, evaluate invariants, continue. Quiescence uses a real macrotask turn (`setImmediate`, `MessageChannel` in browsers).
- **Dead code stays dead.** You cannot cancel a JS promise. After a crash, the old incarnation's `Env` is revoked: pending awaits never resolve, and any effect it attempts is inert. Test this hard.
- **Isolation.** Messages and disk values are structurally cloned; nodes share no references via the engine. Module-level globals in user code _are_ shared: document it.
- **Escape detection.** During a run, use of `Date.now`, `Math.random`, `setTimeout`, `fetch` etc. by user code is detected and reported with a helpful message, and global state is always restored, also on throw. `search` re-runs any failing plan and refuses to report it if the hash differs.
- **Stable identity under edits.** Latency for a message is derived from `hash(seed, MessageKey)`, never from a shared PRNG stream, so removing one fault does not reshuffle everything else. Likewise per-node random streams.
- **Canonical hash.** Same hash across Node, Bun, Chrome. No floats that depend on engine math functions; integer microseconds or ms internally.
- **Runaway protection.** Event budget, livelock detection at a fixed time, and a clear error for each.

### Checkers

- Linearizability: Wing & Gong / Lowe with memoisation and per-key partitioning. Pending ops (client timed out or crashed) may take effect at any later time or never. Cross-check against a brute-force oracle on thousands of small random histories. Budget exhaustion returns "unknown", never "ok".

### Search

Random plans first, then mutation guided by novel abstract states (hash of `observe`d states and event-kind n-grams). Benchmark guided against pure random on the museum and publish the honest table, even where guidance loses.

### Shrink

1. Freeze jitter: convert to `calm` plus explicit `delay`/`drop`/`duplicate` faults that reproduce the trace.
2. ddmin over faults and ops, preserving _the same violation_ (same invariant name), not any failure.
3. Simplify values: round times, shorten durations, prefer weaker faults (`keep` over `torn`).
4. Verify 1-minimality by removing each remaining element once, and record the result. Only claim 1-minimal when checked.

### Debugger (apps/web)

- Space-time diagram: one lane per node, time flows, message lines slanted from send to delivery, crashes/pauses/partitions drawn as physical interruptions of the lane.
- Scrub or step through events; each node shows its observed state at that moment with changes highlighted; disk view separates durable from buffered bytes.
- Click an event: its causal past stays lit, everything else dims.
- What-if: drop, delay or duplicate a message, crash a node here; the run branches; compare the two outcomes.
- Playground: edit exhibit code, run search in a Web Worker, watch it find and shrink a failure. Infinite loops must be killable.
- Share: plan (and edited code) in the URL fragment. Shared code never runs until the visitor clicks Run, and runs only inside a worker without same-origin privileges.
- Fully usable by keyboard, readable on a phone, honours reduced motion, light and dark.

### Museum

Each exhibit: `broken` and `fixed` programs that differ by a small readable diff, scenario, a pinned minimal plan, the story in plain words, and a primary source link that was actually opened and read. Acceptance: broken fails within a stated budget; fixed survives a much larger stated budget; both checked in CI with fixed seeds.

Rooms: Raft (votedFor not persisted; Figure 8 commit of older-term entries; stale leader reads; single-server membership change), Redlock-style lock without fencing tokens, quorum register without read write-back, Kafka-style truncation to high watermark (KIP-101), WAL acknowledged before fsync, rename without directory sync, last-write-wins with clock skew, two-phase commit with unilateral abort, Paxos acceptor forgetting its promise.

## Quality bar

- `pnpm check` = typecheck + lint + unit + property tests, under two minutes on a laptop. Longer searches live in `pnpm soak`.
- Determinism tests: same plan 100x same hash; Node vs Bun vs headless browser same hash.
- MIT licence, README, CONTRIBUTING, architecture doc, CI and Pages workflows. No secrets, no personal data, no telemetry.
- Writing: short plain sentences, no hype, limits stated next to claims.
