import type { Json } from "./json.ts";

/** Name of a server node. Letters, digits, `_`, `-` and `.` only. */
export type NodeId = string;

/**
 * Identifies one message, and keeps identifying it when the plan is edited:
 * `from>to#tag#n`, where `n` counts earlier messages on the same link with the same tag.
 * Messages from clients use an address (`alice/op3/1`) as `from`; see {@link laneOf}.
 */
export type MessageKey = string;

// ---------------------------------------------------------------------------------------------
// What user code runs against

/** Everything a node may use to interact with the world. All of it is simulated. */
export interface Env<M = unknown, S = unknown> {
  readonly id: NodeId;
  /** All server nodes, sorted, including this one. */
  readonly nodes: readonly NodeId[];
  /** 0 on first boot, one more after every restart. */
  readonly incarnation: number;
  /** This node's wall clock in whole milliseconds. Starts at 0; clock faults make it jump or drift. */
  now(): number;
  /** Milliseconds since this incarnation booted. Never goes backwards; ignores jumps, not drift. */
  monotonic(): number;
  /** Seeded random number in [0, 1), from a stream private to this incarnation. */
  random(): number;
  /** Resolves after `ms` milliseconds of this node's time. Never resolves if the node crashes. */
  sleep(ms: number): Promise<void>;
  setTimer(ms: number, fn: () => void | Promise<void>): Timer;
  /** Fire and forget. The message is copied now; it may be lost, delayed, duplicated or reordered. */
  send(to: string, msg: M): void;
  /**
   * Sets the message handler, replacing any earlier one. Messages that arrive while there is no
   * handler are dropped. Replying to `from` answers a client's `request`.
   */
  onMessage(fn: (from: string, msg: M) => void | Promise<void>): void;
  readonly disk: Disk;
  /** Publishes this node's state to invariants and the debugger. Copied now; must be JSON. */
  observe(state: S): void;
  /** Adds a line to the trace. */
  log(text: string, data?: unknown): void;
}

export interface Timer {
  cancel(): void;
}

/**
 * A node's disk. Each operation takes simulated time. Changes are visible to later reads at once,
 * but survive a `lose-unsynced` crash only once synced. See `docs/engine.md` for the exact rules.
 */
export interface Disk {
  /** The file's contents, or `null` if there is no such file. */
  read(path: string): Promise<string | null>;
  /** Replaces the contents in place. Buffered until `fsync`. */
  write(path: string, data: string): Promise<void>;
  /** Adds to the end, creating the file if needed. Buffered until `fsync`. */
  append(path: string, data: string): Promise<void>;
  /** Makes the contents as of this call durable. Rejects if there is no such file. */
  fsync(path: string): Promise<void>;
  /** Atomic, but durable only after `syncDir`. Rejects if `from` does not exist. */
  rename(from: string, to: string): Promise<void>;
  /** Durable only after `syncDir`. Does nothing if there is no such file. */
  remove(path: string): Promise<void>;
  /** All paths, sorted. */
  list(): Promise<string[]>;
  /** Makes file creations, renames and removals as of this call durable. */
  syncDir(): Promise<void>;
}

/**
 * What a client operation runs against. Clients never crash and have perfect clocks, so there is
 * no disk and nothing to observe.
 */
export interface ClientEnv<M = unknown>
  extends Omit<Env<M>, "disk" | "observe" | "incarnation" | "onMessage"> {
  /**
   * Sends `msg` and resolves with the first message sent back to this request's address, from
   * whichever node. Rejects with {@link RequestTimeout} after `timeout` ms; waits forever without.
   */
  request<R = M>(to: NodeId, msg: M, options?: { timeout?: number }): Promise<R>;
}

// ---------------------------------------------------------------------------------------------
// Plan: all nondeterminism, as data

/** One client operation. */
export interface Op<In = Json> {
  /** Unique within the plan. */
  id: string;
  client: string;
  /** Simulated milliseconds at which it starts, whether or not the client's last one finished. */
  at: number;
  input: In;
}

/** Everything that varies between two runs of the same scenario. Plain JSON. */
export interface Plan {
  version: 1;
  /** Drives message latency, loss, `env.random()` and what a torn write leaves behind. */
  seed: number;
  ops: Op[];
  faults: Fault[];
  /**
   * `seeded`: latency varies and messages may be lost or duplicated, as `scenario.network` says.
   * `calm`: every message takes exactly the base latency and only explicit faults interfere.
   */
  jitter: "seeded" | "calm";
}

/** What happens to unsynced data when a node crashes. */
export type CrashDisk = "keep" | "lose-unsynced" | "torn";

/**
 * One misfortune. `id` is unique within the plan. Times are simulated ms.
 * Faults have no effect from `scenario.duration` on, when the world heals.
 */
export type Fault = { id: string } & (
  | {
      kind: "crash";
      node: NodeId;
      at: number;
      /** ms until it boots again; `null` means never. */
      restartAfter: number | null;
      disk: CrashDisk;
    }
  /** The process freezes. Messages and timers queue up and are handled when it wakes. */
  | { kind: "pause"; node: NodeId; at: number; duration: number }
  /**
   * Give exactly one of `groups` (cut between different groups) and `oneWay` (cut from → to only).
   * Nodes and clients named in neither place are unaffected.
   */
  | {
      kind: "partition";
      at: number;
      duration: number;
      groups?: NodeId[][];
      oneWay?: { from: NodeId[]; to: NodeId[] };
    }
  /**
   * Moves the wall clock by `jump` ms. `drift` sets how much too fast the clock then runs, for
   * example 0.01 for 1%; it stays as it was if left out.
   */
  | { kind: "clock"; node: NodeId; at: number; jump: number; drift?: number }
  | { kind: "drop"; message: MessageKey }
  /** Adds `by` ms to the latency. */
  | { kind: "delay"; message: MessageKey; by: number }
  /** Delivers a second copy `by` ms after the first; the base latency if left out. */
  | { kind: "duplicate"; message: MessageKey; by?: number }
);

export type FaultKind = Fault["kind"];

// ---------------------------------------------------------------------------------------------
// Scenario

/** Seeded generator handed to `workload`. */
export interface Gen {
  /** Integer in [min, max], both included. */
  int(min: number, max: number): number;
  /** Number in [0, 1). */
  float(): number;
  /** `true` with the given probability, 0.5 by default. */
  bool(probability?: number): boolean;
  pick<T>(items: readonly T[]): T;
  /**
   * `count` operations with ids `op1`, `op2`..., random clients and random whole-ms start times in
   * `window` (default: the first half of the scenario), sorted by time.
   */
  ops<In>(options: {
    count: number;
    clients: readonly string[];
    window?: Range;
    input: (gen: Gen, index: number) => In;
  }): Op<In>[];
}

/** [min, max], both included. */
export type Range = readonly [min: number, max: number];

/**
 * Upper bounds on what `makePlan` may throw at the system. For each kind the number of faults is
 * drawn between 0 and the bound. Kinds left out are never used.
 */
export interface FaultBudget {
  /** When faults may start. Default: the whole run. */
  window?: Range;
  crash?: { max: number; restartAfter?: Range | null; disk?: readonly CrashDisk[] };
  pause?: { max: number; duration?: Range };
  /** `oneWay` also allows one-directional cuts. */
  partition?: { max: number; duration?: Range; oneWay?: boolean };
  clock?: { max: number; jump: Range; drift?: Range };
  /** Message faults need to know which messages exist: see `makePlan`'s `messages`. */
  drop?: { max: number };
  delay?: { max: number; by: Range };
  duplicate?: { max: number; by?: Range };
}

/** Returns `true`, or a sentence saying what is wrong. Must not depend on anything but `world`. */
export type Check<S = unknown> = (world: World<S>) => true | string;

/**
 * A system and how to exercise it.
 *
 * Type parameters: messages, operation inputs, operation outputs, observed state.
 */
export interface Scenario<M = unknown, In = Json, Out = Json, S = unknown> {
  name: string;
  description?: string;
  /** Runs at boot and again after each restart. Local variables are the node's memory. */
  nodes: Record<NodeId, (env: Env<M, S>) => void | Promise<void>>;
  /**
   * Performs one operation. Throw {@link Indeterminate} (a {@link RequestTimeout} is one) when it
   * is unknown whether the operation took effect; any other error is reported as a violation.
   */
  client: (env: ClientEnv<M>, op: Op<In>) => Promise<Out>;
  workload: (gen: Gen) => Op<In>[];
  faults: FaultBudget;
  /** Simulated ms during which faults may happen. Then the world heals. */
  duration: number;
  /**
   * Simulated ms to keep running after the world heals, before `eventually` is checked.
   * Default: `duration` if there are `eventually` checks, else 0.
   */
  settle?: number;
  /** ms and probabilities. Default: base 5, jitter 5, no random loss or duplication. */
  network?: { base: number; jitter: number; loss?: number; duplicate?: number };
  /** ms per operation: `sync` for fsync and syncDir, `op` for the rest. Default: 0.1 and 1. */
  disk?: { op: number; sync: number };
  /** Label for a message, used in its key and the trace. Default: `msg.type` if it is a string. */
  tag?: (msg: M) => string;
  /** Checked after every event. */
  invariants?: Record<string, Check<S>>;
  /** Checked once, at the end. */
  eventually?: Record<string, Check<S>>;
  /** Checks that the client history is linearizable with respect to this model. */
  // biome-ignore lint/suspicious/noExplicitAny: the state's type matters to nobody but the model
  model?: SequentialModel<any, In, Out>;
}

// biome-ignore lint/suspicious/noExplicitAny: functions take a scenario with any type parameters
export type AnyScenario = Scenario<any, any, any, any>;

/**
 * What the system should look like to a single client doing one thing at a time.
 *
 * States must be JSON values and must not be modified in place.
 */
export interface SequentialModel<State = Json, In = Json, Out = Json> {
  initial(): State;
  /**
   * Applies one operation. Returns the next state, or `false` if `outcome.output` could not have
   * been returned from `state`. When the output is not known, accept whatever it might have been.
   */
  step(
    state: State,
    input: In,
    outcome: { known: true; output: Out } | { known: false },
  ): { state: State } | false;
  /** Operations with different keys are independent and can be checked separately. */
  key?(input: In): string;
}

/** What invariants see. Read only. */
export interface World<S = unknown> {
  /** Simulated ms. */
  readonly t: number;
  readonly nodes: Readonly<Record<NodeId, NodeView<S>>>;
  /** Client operations so far, in the order they started. */
  readonly history: readonly HistoryEntry[];
  /** Every event so far. Use it for properties about the past, not only the present. */
  readonly events: readonly TraceEvent[];
}

export interface NodeView<S = unknown> {
  readonly up: boolean;
  readonly paused: boolean;
  readonly incarnation: number;
  /** What this incarnation last passed to `observe`; `null` if nothing, or if the node is down. */
  readonly state: S | null;
}

// ---------------------------------------------------------------------------------------------
// Trace: what happened

/** One client operation as the client saw it. */
export type HistoryEntry = {
  readonly op: string;
  readonly client: string;
  readonly input: Json;
  readonly start: number;
} & (
  | { readonly status: "ok"; readonly end: number; readonly output: Json }
  /** Still running, or gave up: it may have taken effect, may do so later, or never. */
  | { readonly status: "unknown"; readonly end: null; readonly reason: string }
);

export interface Trace {
  version: 1;
  /** `scenario.name`. */
  scenario: string;
  plan: Plan;
  /** `events[i].id === i`. */
  events: TraceEvent[];
  history: HistoryEntry[];
  /** The first violation, at which the run stopped. */
  violation: Violation | null;
  /**
   * Covers events, history and violation, but not the plan. Equal hashes mean equal behaviour.
   * Computed when first read.
   */
  readonly hash: string;
  stats: TraceStats;
}

export interface TraceStats {
  /** Queue entries processed: deliveries, timers, disk completions, faults... */
  steps: number;
  /** Simulated ms at which the run stopped. */
  time: number;
  sent: number;
  delivered: number;
  dropped: number;
  /** Faults that never had any effect: message never sent, node already down, run over... */
  unusedFaults: string[];
  /**
   * Verdict on the client history. `unknown` means that the checker gave up: that is not a pass.
   * `null` if the scenario has no model, or the run stopped at another violation first.
   */
  linearizability: "ok" | "violation" | "unknown" | null;
}

export interface Violation {
  kind: "invariant" | "eventually" | "linearizability" | "exception";
  /** Name of the check, or of the error class. Together with `kind`, "the same violation". */
  name: string;
  message: string;
  /** Id of the event after which it was seen. */
  event: number;
  t: number;
  /** For exceptions, where it was thrown. For humans; not part of the hash. */
  stack?: string;
  /** For linearizability violations, how far an explanation got. Not part of the hash. */
  linearization?: Linearization;
}

/** Why a history is not linearizable. */
export interface Linearization {
  /** The key whose operations are at fault, if the model has keys. */
  key: string | null;
  /**
   * The operation whose response made the history impossible. Up to the moment before it, some
   * order of the operations still explained everything.
   */
  stuck: string;
  /**
   * Such an order: the longest linearizable prefix of the history, with the state after each
   * operation. It may contain operations that had not finished. It is one example of possibly many.
   */
  prefix: { op: string; state: Json }[];
}

export type DropReason =
  /** A `drop` fault. */
  | "fault"
  /** Random loss from `scenario.network`. */
  | "loss"
  | "partition"
  /** The receiver was down. */
  | "down"
  /** The receiver had no message handler, or the request was already over. */
  | "not-listening";

/** The disk operation behind a `disk` event. */
export type DiskOp =
  | { op: "read" | "fsync" | "remove"; path: string }
  | { op: "write" | "append"; path: string; data: string }
  | { op: "rename"; path: string; to: string }
  | { op: "list" | "syncDir" };

export type TraceEvent = {
  /** Position in `trace.events`. */
  readonly id: number;
  /** Simulated ms, to the microsecond. */
  readonly t: number;
  /** The lane it belongs to: a node, a client, or `null` for the world as a whole. */
  readonly node: string | null;
  /**
   * The event that brought this one about: send → deliver, timer set → fire, crash → boot. For
   * things code does, the event it was handling.
   */
  readonly cause: number | null;
  /** The previous event in the same lane. */
  readonly prev: number | null;
} & TracePayload;

export type TracePayload =
  | { readonly kind: "boot"; readonly incarnation: number }
  | { readonly kind: "timer-set"; readonly fires: number; readonly sleep: boolean }
  | { readonly kind: "timer-fire" }
  | {
      readonly kind: "send";
      readonly key: MessageKey;
      readonly from: string;
      readonly to: string;
      readonly tag: string;
      readonly msg: Json;
      /** ms until delivery, or `null` if it was dropped on sending. */
      readonly latency: number | null;
      /** Ids of the message faults that applied. */
      readonly faults: readonly string[];
    }
  /** A second copy was put on the wire. `fault` is `null` for random duplication. */
  | {
      readonly kind: "duplicate";
      readonly key: MessageKey;
      readonly latency: number;
      readonly fault: string | null;
    }
  | {
      readonly kind: "drop";
      readonly key: MessageKey;
      readonly reason: DropReason;
      readonly fault: string | null;
    }
  | { readonly kind: "deliver"; readonly key: MessageKey; readonly from: string }
  | ({ readonly kind: "disk" } & Readonly<DiskOp>)
  /** `error` is set if the operation was rejected. */
  | { readonly kind: "disk-done"; readonly error: string | null }
  | { readonly kind: "observe"; readonly state: Json }
  | { readonly kind: "log"; readonly text: string; readonly data: Json }
  | { readonly kind: "crash"; readonly fault: string; readonly disk: CrashDisk }
  | { readonly kind: "pause"; readonly fault: string }
  | { readonly kind: "resume" }
  | { readonly kind: "partition"; readonly fault: string }
  | { readonly kind: "partition-end"; readonly fault: string }
  | {
      readonly kind: "clock";
      readonly fault: string;
      readonly jump: number;
      readonly drift: number;
    }
  /** `scenario.duration` was reached: all faults end. */
  | { readonly kind: "heal" }
  | { readonly kind: "invoke"; readonly op: string; readonly input: Json }
  | { readonly kind: "respond"; readonly op: string; readonly output: Json }
  | { readonly kind: "give-up"; readonly op: string; readonly reason: string }
  /** User code threw. `message` is not part of the hash: engines word their errors differently. */
  | { readonly kind: "exception"; readonly name: string; readonly message: string }
  | { readonly kind: "end" };

export type TraceEventKind = TracePayload["kind"];
