import { laneOf } from "./address.ts";
import { MachineClock } from "./clock.ts";
import { crashSeed } from "./disk-at.ts";
import { DiskImage } from "./disk-image.ts";
import { BadluckError, Indeterminate, RequestTimeout } from "./errors.ts";
import { catchRejections, enter, leave, rejectionsArriveLate, type Trap } from "./guard.ts";
import { hashTrace } from "./hash.ts";
import { copyJson, freezeJson, type Json } from "./json.ts";
import { checkLinearizability } from "./linearizability.ts";
import { type Entry, EventQueue, type Outcome } from "./queue.ts";
import { hash32, mix32, Random } from "./random.ts";
import { queueTurn } from "./turns.ts";
import type {
  AnyScenario,
  Check,
  ClientEnv,
  Disk,
  DiskOp,
  DropReason,
  Env,
  Fault,
  HistoryEntry,
  NodeId,
  NodeView,
  Op,
  Plan,
  Timer,
  Trace,
  TraceEvent,
  TracePayload,
  TraceStats,
  Violation,
  World,
} from "./types.ts";
import { endOf } from "./validate.ts";

/** Turns queued at a time. Other code of the process gets to run between batches. */
const BATCH = 64;
/** Entries processed without time advancing before it counts as a livelock. */
const MAX_AT_ONE_INSTANT = 10_000;
/** `Env` calls in one step before it counts as a busy loop. */
const MAX_CALLS_PER_STEP = 1_000_000;

type Handler = (from: string, msg: unknown) => void | Promise<void>;
type FaultOf<K extends Fault["kind"]> = Extract<Fault, { kind: K }>;

/** One life of a node, or one client operation: the owner of some running user code. */
interface Process {
  readonly lane: string;
  /** Once false, nothing this process does has any effect. */
  alive: boolean;
  handler: Handler | null;
  readonly random: Random;
  readonly clock: MachineClock;
  /** Local time at boot, for `monotonic`. */
  readonly bootedAt: number;
  /** Clock readings at death. They stand still from then on, unlike the machine's clock. */
  lastWords: { wall: number; monotonic: number } | null;
}

interface MutableNodeView {
  up: boolean;
  paused: boolean;
  incarnation: number;
  state: Json | null;
}

/** One machine. Outlives its processes. */
interface Machine {
  readonly id: NodeId;
  readonly clock: MachineClock;
  readonly disk: DiskImage;
  readonly view: MutableNodeView;
  process: Process | null;
  /** While paused: when to resume, and the pause event that decided that. */
  pause: { until: number; cause: number } | null;
  /** What arrived while paused, in order. `lost` runs instead if the node crashes first. */
  backlog: { act: () => Outcome; lost?: () => void }[];
}

/** ms → µs */
const us = (ms: number) => Math.round(ms * 1000);
/** Leaves out the engine's own part of a stack trace. Not every JavaScript engine has it. */
const { captureStackTrace } = Error as {
  captureStackTrace?: (error: Error, below?: (...args: never[]) => unknown) => void;
};

/** µs → ms */
const ms = (us: number) => us / 1000;

/**
 * Checks get to see the engine's own list of events, as copying it after every step would be slow.
 * Shadows the methods that would modify it.
 */
function guardedList<T>(): T[] {
  const list: T[] = [];
  for (const name of ["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill"]) {
    const value = () => {
      throw new TypeError(`world.events is read-only. Copy it first: [...events].${name}()`);
    };
    Object.defineProperty(list, name, { value });
  }
  return list;
}

/** Executes one plan. Single use. */
export class Simulation {
  readonly #scenario: AnyScenario;
  readonly #plan: Plan;
  readonly #maxEvents: number;
  readonly #nodeIds: readonly NodeId[];
  readonly #machines = new Map<NodeId, Machine>();
  readonly #clients: ReadonlySet<string>;
  /** Requests waiting for an answer, by address. */
  readonly #requests = new Map<string, (msg: Json) => void>();
  readonly #network: { base: number; jitter: number; loss: number; duplicate: number };
  readonly #diskTime: { op: number; sync: number };
  /** µs at which the world heals, and at which the run ends. */
  readonly #healAt: number;
  readonly #endAt: number;

  readonly #queue = new EventQueue();
  #seq = 0;
  /** µs */
  #now = 0;
  #healed = false;
  readonly #partitions = new Set<FaultOf<"partition">>();
  readonly #messageFaults = new Map<string, FaultOf<"drop" | "delay" | "duplicate">[]>();
  readonly #messageCounts = new Map<string, number>();
  readonly #usedFaults = new Set<string>();

  readonly #events = guardedList<TraceEvent>();
  readonly #lastInLane = new Map<string, number>();
  /** Frozen, and replaced when something changes, since checks get to see it. */
  #history: readonly HistoryEntry[] = Object.freeze([]);
  readonly #world: World;
  readonly #invariants: [string, Check][];
  readonly #stats = { steps: 0, sent: 0, delivered: 0, dropped: 0 };
  #linearizability: TraceStats["linearizability"] = null;

  /** The event being handled: the cause of whatever user code does meanwhile. */
  #cause: number | null = null;
  #currentLane: string | null = null;
  #stepOpen = false;
  #callsThisStep = 0;
  #entriesThisInstant = 0;
  #exception: Violation | null = null;
  #violation: Violation | null = null;
  /** Set when no trustworthy trace can be produced any more. */
  #fatal: BadluckError | null = null;

  /** The `end` entry was processed. */
  #ended = false;
  /** No more simulated code may run, whatever the reason. */
  #finished = false;
  #insideBatch = false;
  #stopCatching: (() => void) | null = null;
  #settle!: { resolve: (trace: Trace) => void; reject: (error: unknown) => void };

  constructor(scenario: AnyScenario, plan: Plan, maxEvents: number) {
    this.#scenario = scenario;
    this.#plan = plan;
    this.#maxEvents = maxEvents;
    this.#nodeIds = Object.freeze(Object.keys(scenario.nodes).sort());
    this.#clients = new Set(plan.ops.map((op) => op.client));
    this.#healAt = us(scenario.duration);
    this.#endAt = us(endOf(scenario));
    const { base, jitter, loss = 0, duplicate = 0 } = scenario.network ?? { base: 5, jitter: 5 };
    this.#network = { base: us(base), jitter: us(jitter), loss, duplicate };
    const { op, sync } = scenario.disk ?? { op: 0.1, sync: 1 };
    this.#diskTime = { op: us(op), sync: us(sync) };
    this.#invariants = Object.entries(scenario.invariants ?? {});

    const views: Record<NodeId, NodeView> = {};
    for (const id of this.#nodeIds) {
      const view: MutableNodeView = { up: false, paused: false, incarnation: 0, state: null };
      views[id] = Object.freeze({
        get up() {
          return view.up;
        },
        get paused() {
          return view.paused;
        },
        get incarnation() {
          return view.incarnation;
        },
        get state() {
          return view.state;
        },
      });
      this.#machines.set(id, {
        id,
        clock: new MachineClock(),
        disk: new DiskImage(),
        view,
        process: null,
        pause: null,
        backlog: [],
      });
    }
    const now = () => ms(this.#now);
    const history = () => this.#history;
    this.#world = Object.freeze({
      get t() {
        return now();
      },
      nodes: Object.freeze(views),
      get history() {
        return history();
      },
      events: this.#events,
    });
    this.#scheduleInitial();
  }

  /** The order here decides which goes first among things planned for the same instant. */
  #scheduleInitial(): void {
    for (const machine of this.#machines.values()) this.#at(0, () => this.#boot(machine, null));
    for (const fault of this.#plan.faults) {
      if ("message" in fault) {
        const list = this.#messageFaults.get(fault.message);
        if (list === undefined) this.#messageFaults.set(fault.message, [fault]);
        else list.push(fault);
      } else if (us(fault.at) < this.#healAt) {
        this.#at(us(fault.at), () => this.#inflict(fault));
      }
    }
    this.#at(this.#healAt, () => this.#heal());
    for (const op of this.#plan.ops) this.#at(us(op.at), () => this.#invoke(op));
    this.#queue.push({
      t: this.#endAt,
      seq: Number.POSITIVE_INFINITY,
      act: () => this.#end(),
      cancelled: false,
    });
  }

  run(): Promise<Trace> {
    return new Promise((resolve, reject) => {
      this.#settle = { resolve, reject };
      if (rejectionsArriveLate) this.#catchRejections();
      this.#queueBatch();
    });
  }

  // -------------------------------------------------------------------------------------------
  // The loop

  /**
   * Queues turns that run back to back. Each closes the step before it, whose microtasks are done
   * by then, and starts the next one. The last only closes, so that simulated code never runs
   * outside a batch, and other code of the process never runs inside one.
   */
  #queueBatch(): void {
    for (let i = 0; i <= BATCH; i++) queueTurn(() => this.#turn(i));
  }

  #turn(i: number): void {
    if (this.#finished) return;
    try {
      if (i === 0) this.#enter();
      this.#closeStep();
      if (this.#violation === null && i < BATCH) this.#advance();
      if (this.#violation !== null || this.#ended) {
        this.#finish(null);
      } else if (i === BATCH) {
        this.#leave();
        this.#queueBatch();
      }
    } catch (error) {
      this.#finish(error);
    }
  }

  /** Processes entries until one has run user code, whose microtasks must drain first. */
  #advance(): void {
    while (!this.#ended) {
      const entry = this.#queue.pop()!; // Never empty: the end is always in there.
      if (entry.cancelled) continue;
      if (entry.t > this.#now) {
        this.#now = entry.t;
        this.#entriesThisInstant = 0;
      } else if (++this.#entriesThisInstant > MAX_AT_ONE_INSTANT) {
        throw this.#fail(
          "runaway",
          `time is stuck at ${ms(this.#now)} ms: ${MAX_AT_ONE_INSTANT} things happened without it ` +
            "advancing. Look for a loop around sleep(0) or a timer of 0 ms.",
        );
      }
      this.#cause = null;
      this.#callsThisStep = 0;
      const outcome = entry.act();
      if (outcome === "nothing") continue;
      this.#stats.steps++;
      this.#stepOpen = true;
      if (outcome === "ran") return;
      this.#closeStep();
      if (this.#violation !== null) return;
    }
  }

  /** Looks at the world after a step, once everything the step set in motion has come to rest. */
  #closeStep(): void {
    if (this.#fatal !== null) throw this.#fatal;
    if (!this.#stepOpen) return;
    this.#stepOpen = false;
    this.#currentLane = null;
    this.#violation = this.#exception ?? this.#check("invariant", this.#invariants);
  }

  #check(kind: "invariant" | "eventually", checks: [string, Check][]): Violation | null {
    for (const [name, check] of checks) {
      let result: unknown;
      try {
        result = check(this.#world);
      } catch (error) {
        if (this.#fatal !== null) throw this.#fatal;
        throw new BadluckError("scenario-threw", `${kind} "${name}" threw: ${error}`, {
          cause: error,
        });
      }
      if (this.#fatal !== null) throw this.#fatal;
      if (typeof result === "object" && result !== null && "then" in result) {
        throw new BadluckError(
          "scenario-threw",
          `${kind} "${name}" returned a promise. A check looks at one moment, so it cannot wait.`,
        );
      }
      if (result !== true) return this.#violated(kind, name, String(result));
    }
    return null;
  }

  #violated(kind: Violation["kind"], name: string, message: string): Violation {
    const event = this.#cause ?? this.#events.length - 1;
    return { kind, name, message, event, t: ms(this.#now) };
  }

  #finish(error: unknown): void {
    this.#finished = true;
    this.#leave();
    if (rejectionsArriveLate) {
      queueTurn(() => queueTurn(() => this.#conclude(this.#fatal ?? error)));
    } else {
      this.#conclude(error);
    }
  }

  #conclude(error: unknown): void {
    if (rejectionsArriveLate) this.#stopCatching?.();
    if (error !== null) {
      this.#settle.reject(error);
      return;
    }
    try {
      this.#settle.resolve(this.#trace());
    } catch (problem) {
      this.#settle.reject(problem);
    }
  }

  #trace(): Trace {
    const used = this.#usedFaults;
    const events = [...this.#events];
    const history = [...this.#history];
    const violation = this.#violation;
    let hash: string | undefined;
    return {
      version: 1,
      scenario: this.#scenario.name,
      plan: this.#plan,
      events,
      history,
      violation,
      // More than half of the cost of a run, and a search looks at few of them.
      get hash() {
        hash ??= hashTrace(events, history, violation);
        return hash;
      },
      stats: {
        ...this.#stats,
        time: ms(this.#now),
        unusedFaults: this.#plan.faults.map((f) => f.id).filter((id) => !used.has(id)),
        linearizability: this.#linearizability,
      },
    };
  }

  // -------------------------------------------------------------------------------------------
  // Keeping simulated and real apart

  readonly #trap: Trap = {
    escaped: (what, instead) => {
      const who = this.#currentLane === null ? "a check or tag function" : this.#currentLane;
      return this.#fail(
        "escape",
        `${what} was called by ${who} at ${ms(this.#now)} ms. Its result differs from run to run, ` +
          `so this run could not be repeated. Use ${instead} instead.`,
      );
    },
    fatal: (error) => {
      this.#fatal ??= error;
      return error;
    },
  };

  #fail(code: "escape" | "runaway" | "unhandled-rejection", message: string): BadluckError {
    this.#fatal ??= new BadluckError(code, `scenario "${this.#scenario.name}": ${message}`);
    return this.#fatal;
  }

  #enter(): void {
    this.#insideBatch = true;
    if (!rejectionsArriveLate) this.#catchRejections();
    enter(this.#trap);
  }

  #leave(): void {
    if (!this.#insideBatch) return;
    this.#insideBatch = false;
    leave();
    if (!rejectionsArriveLate) this.#stopCatching?.();
  }

  #catchRejections(): void {
    this.#stopCatching = catchRejections((reason) => {
      if (this.#fatal !== null) return;
      const text = reason instanceof Error ? (reason.stack ?? String(reason)) : String(reason);
      this.#fail(
        "unhandled-rejection",
        "a promise rejected and nothing handled it. Await it, return it from the handler, or " +
          `catch it. The reason was: ${text}`,
      );
    });
  }

  /** Every `Env` method starts here. Returns whether the call may have an effect. */
  #admit(process: Process): boolean {
    if (this.#finished) return false;
    if (++this.#callsThisStep > MAX_CALLS_PER_STEP) {
      throw this.#fail(
        "runaway",
        `${process.lane} made ${MAX_CALLS_PER_STEP} calls at ${ms(this.#now)} ms without waiting. ` +
          "The clock does not advance while code runs, so polling it never ends.",
      );
    }
    if (!process.alive) return false;
    if (this.#fatal !== null) throw this.#fatal;
    if (!this.#insideBatch) {
      throw this.#fail(
        "escape",
        `code of ${process.lane} resumed after waiting for something outside the simulation, such ` +
          "as a file, the network or a real timer. When that finishes differs from run to run.",
      );
    }
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Recording and scheduling

  #record(index: number, entry: HistoryEntry): void {
    const history = [...this.#history];
    history[index] = Object.freeze(entry);
    this.#history = Object.freeze(history);
  }

  #emit(node: string | null, cause: number | null, payload: TracePayload): number {
    const id = this.#events.length;
    if (id >= this.#maxEvents) {
      throw this.#fail(
        "runaway",
        `the run reached its limit of ${this.#maxEvents} events at ${ms(this.#now)} ms. Look for a ` +
          "message storm or a busy loop, or raise maxEvents.",
      );
    }
    let prev: number | null = null;
    if (node !== null) {
      prev = this.#lastInLane.get(node) ?? null;
      this.#lastInLane.set(node, id);
    }
    this.#events[id] = Object.freeze({
      id,
      t: ms(this.#now),
      node,
      cause,
      prev,
      ...payload,
    }) as TraceEvent;
    return id;
  }

  /** Emits the event a step is about; what follows in this step is caused by it. */
  #begin(node: string | null, cause: number | null, payload: TracePayload): number {
    this.#cause = this.#emit(node, cause, payload);
    return this.#cause;
  }

  #at(t: number, act: () => Outcome): Entry {
    const entry: Entry = { t, seq: this.#seq++, act, cancelled: false };
    this.#queue.push(entry);
    return entry;
  }

  /** Runs `act` when the process gets to run, which may be after a pause, or never. */
  #whenRunning(process: Process, act: () => Outcome): Outcome {
    if (!process.alive) return "nothing";
    const machine = this.#machines.get(process.lane);
    if (machine === undefined || machine.pause === null) return act();
    machine.backlog.push({ act: () => (process.alive ? act() : "nothing") });
    return "nothing";
  }

  /** Calls user code and watches how it ends. */
  #enterCode(process: Process, code: () => unknown): Outcome {
    this.#currentLane = process.lane;
    try {
      const result = code();
      if (typeof result === "object" && result !== null && "then" in result) {
        Promise.resolve(result).catch((error) => this.#threw(process, error));
      }
    } catch (error) {
      this.#threw(process, error);
    }
    return "ran";
  }

  #threw(process: Process, error: unknown): void {
    if (!process.alive || this.#finished || this.#fatal !== null || this.#exception !== null)
      return;
    const isError = error instanceof Error;
    const name = isError ? error.name : typeof error;
    const message = isError ? error.message : String(error);
    try {
      this.#emit(process.lane, this.#cause, { kind: "exception", name, message });
    } catch {
      return; // Out of events, which is fatal and already recorded.
    }
    this.#exception = this.#violated("exception", name, `${process.lane} threw: ${message}`);
    if (isError && error.stack !== undefined) this.#exception.stack = error.stack;
  }

  // -------------------------------------------------------------------------------------------
  // Nodes and faults

  #boot(machine: Machine, crash: number | null): Outcome {
    const { view, clock } = machine;
    if (crash !== null) view.incarnation++;
    view.up = true;
    const { incarnation } = view;
    const process = this.#spawn(machine.id, `node/${machine.id}/${incarnation}`, clock);
    machine.process = process;
    this.#begin(machine.id, crash, { kind: "boot", incarnation });
    const env = this.#nodeEnv(machine, process);
    return this.#enterCode(process, () => this.#scenario.nodes[machine.id]!(env));
  }

  #spawn(lane: string, stream: string, clock: MachineClock): Process {
    return {
      lane,
      alive: true,
      handler: null,
      random: new Random(this.#plan.seed, stream),
      clock,
      bootedAt: clock.local(this.#now),
      lastWords: null,
    };
  }

  #kill(process: Process): void {
    process.lastWords = {
      wall: process.clock.wall(this.#now),
      monotonic: process.clock.local(this.#now) - process.bootedAt,
    };
    process.alive = false;
    process.handler = null;
  }

  #inflict(fault: Exclude<Fault, { message: string }>): Outcome {
    switch (fault.kind) {
      case "crash":
        return this.#crash(this.#machines.get(fault.node)!, fault);
      case "pause":
        return this.#pause(this.#machines.get(fault.node)!, fault);
      case "partition": {
        this.#usedFaults.add(fault.id);
        this.#partitions.add(fault);
        const start = this.#begin(null, null, { kind: "partition", fault: fault.id });
        this.#at(this.#faultEnd(fault.duration), () => {
          this.#partitions.delete(fault);
          this.#begin(null, start, { kind: "partition-end", fault: fault.id });
          return "changed";
        });
        return "changed";
      }
      case "clock": {
        this.#usedFaults.add(fault.id);
        const { clock } = this.#machines.get(fault.node)!;
        clock.jump(us(fault.jump));
        if (fault.drift !== undefined) clock.setDrift(this.#now, fault.drift);
        const drift = fault.drift ?? clock.drift;
        this.#begin(fault.node, null, { kind: "clock", fault: fault.id, jump: fault.jump, drift });
        return "changed";
      }
    }
  }

  /** Every fault is over when the world heals. */
  #faultEnd(duration: number): number {
    return Math.min(this.#now + us(duration), this.#healAt);
  }

  #crash(machine: Machine, fault: FaultOf<"crash">): Outcome {
    if (machine.process === null) return "nothing";
    this.#usedFaults.add(fault.id);
    const crash = this.#begin(machine.id, null, {
      kind: "crash",
      fault: fault.id,
      disk: fault.disk,
    });
    this.#kill(machine.process);
    machine.process = null;
    machine.pause = null;
    machine.view.up = false;
    machine.view.paused = false;
    machine.view.state = null;
    const { backlog } = machine;
    machine.backlog = [];
    for (const item of backlog) item.lost?.();
    machine.disk.crash(fault.disk, crashSeed(this.#plan.seed, fault.id));
    if (fault.restartAfter !== null) {
      this.#at(this.#faultEnd(fault.restartAfter), () => this.#boot(machine, crash));
    }
    return "changed";
  }

  #pause(machine: Machine, fault: FaultOf<"pause">): Outcome {
    const { process } = machine;
    if (process === null) return "nothing";
    this.#usedFaults.add(fault.id);
    const cause = this.#begin(machine.id, null, { kind: "pause", fault: fault.id });
    const until = this.#faultEnd(fault.duration);
    if (machine.pause === null || until > machine.pause.until) machine.pause = { until, cause };
    machine.view.paused = true;
    this.#at(until, () => {
      if (!process.alive || machine.pause === null || machine.pause.until > until) return "nothing";
      this.#begin(machine.id, machine.pause.cause, { kind: "resume" });
      machine.pause = null;
      machine.view.paused = false;
      const { backlog } = machine;
      machine.backlog = [];
      for (const item of backlog) {
        // Another pause or a crash may come first, at this same instant.
        const retry = (): Outcome => {
          if (!process.alive) {
            item.lost?.();
            return "nothing";
          }
          if (machine.pause === null) return item.act();
          machine.backlog.push(item);
          return "nothing";
        };
        this.#at(this.#now, retry);
      }
      return "changed";
    });
    return "changed";
  }

  #heal(): Outcome {
    this.#healed = true;
    for (const { clock } of this.#machines.values()) {
      if (clock.drift !== 0) clock.setDrift(this.#now, 0);
    }
    this.#begin(null, null, { kind: "heal" });
    return "changed";
  }

  #end(): Outcome {
    this.#ended = true;
    this.#begin(null, null, { kind: "end" });
    this.#violation = this.#check("invariant", this.#invariants);
    this.#violation ??= this.#check("eventually", Object.entries(this.#scenario.eventually ?? {}));
    const { model } = this.#scenario;
    if (this.#violation === null && model !== undefined) {
      const outcome = checkLinearizability(model, this.#history);
      if (this.#fatal !== null) throw this.#fatal;
      this.#linearizability = outcome.result;
      if (outcome.result === "violation") {
        const { key, stuck, prefix, message } = outcome;
        this.#violation = this.#violated("linearizability", "linearizable", message);
        this.#violation.linearization = { key, stuck, prefix };
      }
    }
    return "nothing"; // Nothing left to check: that just happened.
  }

  // -------------------------------------------------------------------------------------------
  // Network

  #send(process: Process, from: string, to: string, msg: unknown): void {
    if (!this.#admit(process)) return;
    if (!this.#machines.has(to) && !(to.includes("/") && this.#clients.has(laneOf(to)))) {
      throw new TypeError(`cannot send to "${to}": there is no such node`);
    }
    const copy = freezeJson(msg, "message");
    const tag = this.#tagOf(copy);
    const link = `${from}>${to}#${tag}`;
    const count = this.#messageCounts.get(link) ?? 0;
    this.#messageCounts.set(link, count + 1);
    const key = `${link}#${count}`;
    const { base, jitter, loss, duplicate } = this.#network;
    const lane = process.lane;
    this.#stats.sent++;

    // Chance is derived from the message's own key, so other messages cannot influence it.
    const random = this.#plan.jitter === "seeded" && !this.#healed;
    const keyHash = random ? hash32(this.#plan.seed, key) : 0;
    const chance = (n: number) => mix32(keyHash + Math.imul(n, 0x9e3779b9)) / 0x1_0000_0000;

    const applied = this.#healed ? undefined : this.#messageFaults.get(key);
    const faults: string[] = [];
    let latency = base + (random ? Math.floor(chance(1) * (jitter + 1)) : 0);
    let dropped: { reason: DropReason; fault: string | null } | null = null;
    if (applied !== undefined) {
      for (const fault of applied) {
        faults.push(fault.id);
        this.#usedFaults.add(fault.id);
        if (fault.kind === "delay") latency += us(fault.by);
        if (fault.kind === "drop") dropped ??= { reason: "fault", fault: fault.id };
      }
    }
    if (dropped === null) {
      const cut = this.#cutBetween(lane, laneOf(to));
      if (cut !== null) dropped = { reason: "partition", fault: cut };
      else if (random && chance(2) < loss) dropped = { reason: "loss", fault: null };
    }
    const sent = this.#emit(lane, this.#cause, {
      kind: "send",
      key,
      from,
      to,
      tag,
      msg: copy,
      latency: dropped === null ? ms(latency) : null,
      faults,
    });
    if (dropped !== null) {
      this.#drop(lane, sent, key, dropped.reason, dropped.fault);
      return;
    }
    const deliverAfter = (delay: number) =>
      this.#at(this.#now + delay, () => this.#arrive(sent, key, from, to, copy));
    deliverAfter(latency);

    const again = (extra: number, fault: string | null) => {
      const total = latency + extra;
      this.#emit(lane, sent, { kind: "duplicate", key, latency: ms(total), fault });
      deliverAfter(total);
    };
    if (applied !== undefined) {
      for (const fault of applied) {
        if (fault.kind === "duplicate") {
          again(fault.by === undefined ? base : us(fault.by), fault.id);
        }
      }
    }
    if (random && chance(3) < duplicate) again(Math.floor(chance(4) * (base + jitter + 1)), null);
  }

  #tagOf(msg: Json): string {
    const { tag } = this.#scenario;
    if (tag !== undefined) {
      try {
        return String(tag(msg));
      } catch (error) {
        throw this.#trap.fatal(
          this.#fatal ??
            new BadluckError("scenario-threw", `the tag function threw: ${error}`, {
              cause: error,
            }),
        );
      }
    }
    const type = (msg as { type?: Json } | null)?.type;
    return typeof type === "string" ? type : "msg";
  }

  /** The partition that stops messages between two lanes right now, if any. */
  #cutBetween(from: string, to: string): string | null {
    if (this.#healed) return null;
    for (const { id, groups, oneWay } of this.#partitions) {
      if (oneWay !== undefined) {
        if (oneWay.from.includes(from) && oneWay.to.includes(to)) return id;
      } else if (groups !== undefined) {
        const a = groups.findIndex((group) => group.includes(from));
        const b = groups.findIndex((group) => group.includes(to));
        if (a !== -1 && b !== -1 && a !== b) return id;
      }
    }
    return null;
  }

  #drop(lane: string, sent: number, key: string, reason: DropReason, fault: string | null): number {
    this.#stats.dropped++;
    return this.#emit(lane, sent, { kind: "drop", key, reason, fault });
  }

  #arrive(sent: number, key: string, from: string, to: string, msg: Json): Outcome {
    const lane = laneOf(to);
    const lose = (reason: DropReason, fault: string | null = null): Outcome => {
      this.#cause = this.#drop(lane, sent, key, reason, fault);
      return "changed";
    };
    const cut = this.#cutBetween(laneOf(from), lane);
    if (cut !== null) return lose("partition", cut);

    const machine = this.#machines.get(to);
    if (machine === undefined) {
      const answer = this.#requests.get(to);
      if (answer === undefined) return lose("not-listening");
      this.#stats.delivered++;
      this.#begin(lane, sent, { kind: "deliver", key, from });
      this.#currentLane = lane;
      answer(msg);
      return "ran";
    }

    const handle = (): Outcome => {
      const { process } = machine;
      if (process === null) return lose("down");
      const { handler } = process;
      if (handler === null) return lose("not-listening");
      this.#stats.delivered++;
      this.#begin(lane, sent, { kind: "deliver", key, from });
      return this.#enterCode(process, () => handler(from, copyJson(msg, "message")));
    };
    if (machine.pause === null) return handle();
    machine.backlog.push({
      act: handle,
      lost: () => void this.#drop(lane, sent, key, "down", null),
    });
    return "nothing";
  }

  // -------------------------------------------------------------------------------------------
  // Client operations

  #invoke(op: Op): Outcome {
    const lane = op.client;
    const index = this.#history.length;
    const asked = freezeJson(op.input, "input");
    const entry = { op: op.id, client: op.client, input: asked, start: ms(this.#now) };
    this.#record(index, { ...entry, status: "unknown", end: null, reason: "still running" });
    this.#begin(lane, null, { kind: "invoke", op: op.id, input: asked });
    const process = this.#spawn(lane, `op/${op.id}`, new MachineClock());

    const succeed = (result: unknown) => {
      if (!this.#admit(process)) return;
      const output = result === undefined ? null : freezeJson(result, "output");
      this.#record(index, { ...entry, status: "ok", end: ms(this.#now), output });
      this.#emit(lane, this.#cause, { kind: "respond", op: op.id, output });
      this.#kill(process);
    };
    const giveUp = (error: unknown) => {
      if (!(error instanceof Indeterminate)) throw error;
      if (!this.#admit(process)) return;
      const reason = error.message;
      this.#record(index, { ...entry, status: "unknown", end: null, reason });
      this.#emit(lane, this.#cause, { kind: "give-up", op: op.id, reason });
      this.#kill(process);
    };
    const env = this.#clientEnv(process, `${lane}/${op.id}`);
    const input = copyJson(op, "op") as unknown as Op;
    return this.#enterCode(process, async () => {
      let result: unknown;
      try {
        result = await this.#scenario.client(env, input);
      } catch (error) {
        return giveUp(error);
      }
      succeed(result);
    });
  }

  // -------------------------------------------------------------------------------------------
  // What user code gets to hold. Plain closures, so that methods can be passed around freely.

  #commonEnv(process: Process, address: string) {
    const { clock, random } = process;
    return {
      nodes: this.#nodeIds,
      now: () => {
        this.#admit(process);
        return Math.floor(ms(process.lastWords?.wall ?? clock.wall(this.#now)));
      },
      monotonic: () => {
        this.#admit(process);
        return ms(process.lastWords?.monotonic ?? clock.local(this.#now) - process.bootedAt);
      },
      random: () => {
        this.#admit(process);
        return random.next();
      },
      sleep: (duration: number) =>
        new Promise<void>((resolve) => {
          this.#setTimer(process, duration, true, () => {
            this.#currentLane = process.lane;
            resolve();
            return "ran";
          });
        }),
      setTimer: (duration: number, fn: () => void | Promise<void>): Timer =>
        this.#setTimer(process, duration, false, () => this.#enterCode(process, fn)),
      send: (to: string, msg: unknown) => this.#send(process, address, to, msg),
      log: (text: string, data: unknown = null) => {
        if (!this.#admit(process)) return;
        const copy = freezeJson(data, "log data");
        this.#emit(process.lane, this.#cause, { kind: "log", text: String(text), data: copy });
      },
    };
  }

  #setTimer(process: Process, duration: number, sleep: boolean, fire: () => Outcome): Timer {
    if (!this.#admit(process)) return { cancel() {} };
    if (typeof duration !== "number" || !Number.isFinite(duration)) {
      throw new TypeError(`a timer needs a finite number of milliseconds, not ${duration}`);
    }
    const t = this.#now + process.clock.toGlobal(us(Math.max(0, duration)));
    const set = this.#emit(process.lane, this.#cause, { kind: "timer-set", fires: ms(t), sleep });
    const entry = this.#at(t, () =>
      this.#whenRunning(process, () => {
        if (entry.cancelled) return "nothing"; // Cancelled while it waited for a pause to end.
        this.#begin(process.lane, set, { kind: "timer-fire" });
        return fire();
      }),
    );
    return {
      cancel: () => {
        if (this.#admit(process)) entry.cancelled = true;
      },
    };
  }

  #nodeEnv(machine: Machine, process: Process): Env {
    return Object.freeze({
      ...this.#commonEnv(process, machine.id),
      id: machine.id,
      incarnation: machine.view.incarnation,
      onMessage: (fn: Handler) => {
        if (this.#admit(process)) process.handler = fn;
      },
      observe: (state: unknown) => {
        if (!this.#admit(process)) return;
        const copy = freezeJson(state, "observed state");
        machine.view.state = copy;
        this.#emit(machine.id, this.#cause, { kind: "observe", state: copy });
      },
      disk: this.#diskOf(machine, process),
    });
  }

  #clientEnv(process: Process, address: string): ClientEnv {
    let requests = 0;
    const request = <R>(to: NodeId, msg: unknown, options: { timeout?: number } = {}) =>
      new Promise<R>((resolve, reject) => {
        const from = `${address}/${++requests}`;
        this.#send(process, from, to, msg);
        if (!process.alive) return;
        let timer: Timer | undefined;
        const over = () => {
          this.#requests.delete(from);
          timer?.cancel();
        };
        this.#requests.set(from, (answer) => {
          over();
          resolve(copyJson(answer, "message") as R);
        });
        if (options.timeout !== undefined) {
          timer = this.#setTimer(process, options.timeout, false, () => {
            this.#currentLane = process.lane;
            over();
            reject(new RequestTimeout());
            return "ran";
          });
        }
      });
    return Object.freeze({ ...this.#commonEnv(process, address), id: process.lane, request });
  }

  #diskOf(machine: Machine, process: Process): Disk {
    /** `caller` is the method that user code called: where its stack trace should begin. */
    const perform = <R>(op: DiskOp, caller?: (...args: never[]) => unknown): Promise<R> =>
      new Promise<R>((resolve, reject) => {
        if (!this.#admit(process)) return;
        for (const [name, value] of Object.entries(op)) {
          if (typeof value !== "string")
            throw new TypeError(`disk.${op.op}: ${name} is not a string`);
        }
        const started = this.#emit(machine.id, this.#cause, { kind: "disk", ...op });
        const pending = machine.disk.begin(op);
        const { error } = pending;
        // Made here and not when it is thrown, because now the stack still leads to the user's code.
        const failure = error === null ? null : new Error(error);
        if (failure !== null) captureStackTrace?.(failure, caller);
        const isSync = op.op === "fsync" || op.op === "syncDir";
        this.#at(this.#now + (isSync ? this.#diskTime.sync : this.#diskTime.op), () => {
          if (!process.alive) return "nothing";
          // The kernel finishes the operation even if the process is frozen and learns of it later.
          machine.disk.complete(pending);
          const done = this.#begin(machine.id, started, { kind: "disk-done", error });
          const outcome = this.#whenRunning(process, () => {
            this.#cause = done;
            this.#currentLane = process.lane;
            if (failure === null) resolve(pending.result as R);
            else reject(failure);
            return "ran";
          });
          return outcome === "ran" ? "ran" : "changed";
        });
      });
    const disk: Disk = {
      read: (path: string) => perform<string | null>({ op: "read", path }),
      write: (path: string, data: string) => perform<void>({ op: "write", path, data }),
      append: (path: string, data: string) => perform<void>({ op: "append", path, data }),
      fsync: (path: string) => perform<void>({ op: "fsync", path }, disk.fsync),
      rename: (path: string, to: string) => perform<void>({ op: "rename", path, to }, disk.rename),
      remove: (path: string) => perform<void>({ op: "remove", path }),
      list: () => perform<string[]>({ op: "list" }),
      syncDir: () => perform<void>({ op: "syncDir" }),
    };
    return Object.freeze(disk);
  }
}
