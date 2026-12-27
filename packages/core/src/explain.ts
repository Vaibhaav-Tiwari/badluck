import { laneOf } from "./address.ts";
import { diskAt } from "./disk-at.ts";
import type { Json } from "./json.ts";
import type { Fault, Trace, TraceEvent, TraceEventKind, Violation } from "./types.ts";

export interface ExplainOptions {
  /** Leave out the least important steps beyond this many. Default 25. */
  maxSteps?: number;
  /** How to write messages, states and other values. Default: JSON of at most 80 characters. */
  value?: (value: Json) => string;
}

/** Why a violation happened. */
export interface Explanation {
  /** One sentence. */
  summary: string;
  /** What led to the violation, oldest first, and the violation itself. */
  steps: ExplanationStep[];
  /** How many more steps there would have been without `maxSteps`. */
  omitted: number;
}

export interface ExplanationStep {
  /** Id of the trace event. */
  event: number;
  /** Other events the text talks about, such as the sending of a message that arrives here. */
  related: number[];
  t: number;
  node: string | null;
  text: string;
  /**
   * Whether the event is in the causal past of the violation: it could have influenced it. Other
   * steps are there because the check saw them, or because a fault caused them.
   */
  causal: boolean;
}

/** A long partition swallows every heartbeat. A few of them make the point. */
const MOST_CONSEQUENCES = 8;

type EventOf<K extends TraceEventKind> = Extract<TraceEvent, { kind: K }>;

/** How much a step matters, most first. */
const Weight = {
  violation: 0,
  chain: 1,
  fault: 2,
  past: 3,
  context: 4,
  /** Of a fault that has a step of its own: messages lost to a partition or a crash. */
  consequence: 5,
} as const;
type Weight = (typeof Weight)[keyof typeof Weight];

/**
 * Tells the story of a trace's violation.
 *
 * It follows the chain of causes back from the violation and adds the faults that had an effect
 * and the client operations. Everything it says is read off the trace. It does not claim that each
 * step was necessary; shrink the trace first to be left with what is.
 */
export function explain(trace: Trace, options: ExplainOptions = {}): Explanation {
  const { violation } = trace;
  if (violation === null) {
    return { summary: "Nothing went wrong in this run.", steps: [], omitted: 0 };
  }
  const steps = new Story(trace, violation, options.value ?? json).steps();
  const { maxSteps = 25 } = options;
  const ranked = [...steps].sort((a, b) => a.weight - b.weight || b.step.event - a.step.event);
  const important = ranked.filter(({ weight }) => weight < Weight.consequence).length;
  const kept = new Set(
    ranked.slice(0, Math.max(1, Math.min(maxSteps, important + MOST_CONSEQUENCES))),
  );
  return {
    summary: summarize(trace, violation),
    steps: steps.filter((item) => kept.has(item)).map(({ step }) => step),
    omitted: steps.length - kept.size,
  };
}

class Story {
  readonly #value: (value: Json) => string;
  readonly #trace: Trace;
  readonly #violation: Violation;
  readonly #faults: ReadonlyMap<string, Fault>;
  /** Events that could have influenced the violation. */
  readonly #past: Set<number>;
  /** Events that led directly to it, each causing the next. */
  readonly #chain: Set<number>;
  /** Ids of sends whose message was handled or lost at least once. */
  readonly #settled = new Set<number>();

  constructor(trace: Trace, violation: Violation, value: (value: Json) => string) {
    this.#value = value;
    this.#trace = trace;
    this.#violation = violation;
    this.#faults = new Map(trace.plan.faults.map((fault) => [fault.id, fault]));
    const roots = rootsOf(trace, violation);
    this.#past = follow(trace, roots, ["cause", "prev"]);
    // At the end of a run, no single event led to the violation.
    this.#chain = follow(trace, violation.kind === "eventually" ? [] : roots, ["cause"]);
    for (const event of trace.events) {
      if (event.kind === "deliver" || event.kind === "drop") this.#settled.add(event.cause!);
    }
  }

  steps(): { weight: Weight; step: ExplanationStep }[] {
    const result: { weight: Weight; step: ExplanationStep }[] = [];
    for (const event of this.#trace.events) {
      const told = this.#tell(event);
      if (told === null) continue;
      const { id, t, node } = event;
      const causal = this.#past.has(id);
      const { text, weight, related = [] } = told;
      result.push({ weight, step: { event: id, related, t, node, text, causal } });
    }
    const { event, t } = this.#violation;
    result.push({
      weight: Weight.violation,
      step: {
        event,
        related: [],
        t,
        node: this.#trace.events[event]!.node,
        text: verdict(this.#violation),
        causal: true,
      },
    });
    // The violation was seen after everything that its event set in motion.
    const order = (item: (typeof result)[number]) =>
      item.weight === Weight.violation ? Number.POSITIVE_INFINITY : item.step.event;
    return result.sort((a, b) => order(a) - order(b));
  }

  #message(sent: EventOf<"send">): string {
    return `${this.#content(sent)} from ${laneOf(sent.from)} to ${laneOf(sent.to)}`;
  }

  /** The tag, and what else is in the message. */
  #content({ tag, msg }: EventOf<"send">): string {
    let rest: Json = msg;
    if (typeof msg === "object" && msg !== null && !Array.isArray(msg)) {
      const { type, ...others } = msg as { [key: string]: Json };
      rest = type === tag ? others : msg;
      if (Object.keys(rest as object).length === 0) return tag;
    }
    return `${tag}${aside("", this.#value(rest))}`;
  }

  #tell(event: TraceEvent): { text: string; weight: Weight; related?: number[] } | null {
    const inChain = this.#chain.has(event.id);
    const ordinary = this.#past.has(event.id) ? Weight.past : Weight.context;
    const { node } = event;
    switch (event.kind) {
      case "crash":
        return { text: this.#crash(event), weight: Weight.fault };
      case "boot":
        if (event.incarnation > 0) return { text: `${node} started again`, weight: Weight.fault };
        return inChain ? { text: `${node} started`, weight: Weight.chain } : null;
      case "pause":
        return { text: `${node} froze${blame(event.fault)}`, weight: Weight.fault };
      case "resume":
        return {
          text: `${node} woke up and caught up with what had arrived meanwhile`,
          weight: Weight.fault,
          related: [event.cause!],
        };
      case "partition": {
        const fault = this.#faults.get(event.fault);
        const text = fault?.kind === "partition" ? cut(fault, true) : "the network split";
        return { text: `${text}${blame(event.fault)}`, weight: Weight.fault };
      }
      case "partition-end":
        return {
          text: this.#isSplit(event.id)
            ? `a network split was over${blame(event.fault)}, but not the only one`
            : `the network was whole again${blame(event.fault)}`,
          weight: Weight.fault,
          related: [event.cause!],
        };
      case "clock": {
        const fault = this.#faults.get(event.fault);
        const text = fault?.kind === "clock" ? clock(fault, true) : "changed";
        return { text: `the clock of ${node} ${text}${blame(event.fault)}`, weight: Weight.fault };
      }
      case "drop": {
        const sent = this.#sent(event.cause!);
        return {
          text: `${this.#message(sent)} was lost${this.#whyLost(event, sent)}`,
          weight:
            event.reason === "fault" || event.reason === "loss" ? Weight.fault : Weight.consequence,
          related: event.id === sent.id ? [] : [sent.id],
        };
      }
      case "duplicate": {
        const who = event.fault === null ? "by chance" : `by ${event.fault}`;
        return {
          text: `${this.#message(this.#sent(event.cause!))} was duplicated ${who}`,
          weight: Weight.fault,
          related: [event.cause!],
        };
      }
      case "send": {
        const held = this.#heldUp(event);
        if (held === null || this.#settled.has(event.id) || event.latency === null) return null;
        // The only way to arrive without being handled is to find the receiver frozen.
        const isThere = event.t + event.latency < this.#violation.t;
        const where = isThere ? `waits for ${laneOf(event.to)} to wake up` : "is still on its way";
        return {
          text: `${this.#message(event)} was ${held} and ${where}`,
          weight: Weight.fault,
        };
      }
      case "deliver": {
        const sent = this.#sent(event.cause!);
        const held = this.#heldUp(sent);
        if (!inChain && held === null) return null;
        const took = `sent ${ms(event.t - sent.t)} earlier${held === null ? "" : ` and ${held}`}`;
        return {
          text: `${node} received ${this.#content(sent)} from ${laneOf(sent.from)}, ${took}`,
          weight: held === null ? Weight.chain : Weight.fault,
          related: [sent.id],
        };
      }
      case "timer-fire":
        return inChain ? { text: `a timer went off on ${node}`, weight: Weight.chain } : null;
      case "disk-done": {
        if (!inChain) return null;
        const started = this.#trace.events[event.cause!] as EventOf<"disk">;
        const what = "path" in started ? `${started.op} of ${started.path}` : started.op;
        const outcome = event.error === null ? "completed" : `failed: ${event.error}`;
        return {
          text: `${node}'s ${what} ${outcome}`,
          weight: Weight.chain,
          related: [started.id],
        };
      }
      case "observe":
        if (!inChain && (event.cause === null || !this.#chain.has(event.cause))) return null;
        return { text: `${node}'s state became ${this.#value(event.state)}`, weight: Weight.chain };
      case "log":
        if (event.cause === null || !this.#chain.has(event.cause)) return null;
        return {
          text: `${node} logged "${event.text}"${event.data === null ? "" : ` ${this.#value(event.data)}`}`,
          weight: Weight.chain,
        };
      case "invoke":
        return {
          text: `${node} started ${event.op}${event.input === null ? "" : aside(":", this.#value(event.input))}`,
          weight: inChain ? Weight.chain : ordinary,
        };
      case "respond": {
        // A plain null usually means "done", unless answers are what this is about.
        const silent = event.output === null && this.#violation.kind !== "linearizability";
        return {
          text: `${node}'s ${event.op} finished${silent ? "" : ` and returned ${this.#value(event.output)}`}`,
          weight: inChain ? Weight.chain : ordinary,
        };
      }
      case "give-up":
        return {
          text: `${node} gave up on ${event.op} (${event.reason}), not knowing whether it took effect`,
          weight: inChain ? Weight.chain : ordinary,
        };
      default:
        return null;
    }
  }

  #sent(id: number): EventOf<"send"> {
    return this.#trace.events[id] as EventOf<"send">;
  }

  /** Whether some partition is in force right after an event. */
  #isSplit(id: number): boolean {
    const open = new Set<string>();
    for (const event of this.#trace.events.slice(0, id + 1)) {
      if (event.kind === "partition") open.add(event.fault);
      else if (event.kind === "partition-end") open.delete(event.fault);
    }
    return open.size > 0;
  }

  /** How `delay` faults affected a message, if they did. */
  #heldUp(sent: EventOf<"send">): string | null {
    const delays = sent.faults
      .map((id) => this.#faults.get(id))
      .filter((fault) => fault?.kind === "delay");
    if (delays.length === 0) return null;
    const total = delays.reduce((sum, { by }) => sum + by, 0);
    return `held up for ${ms(total)}${blame(delays.map(({ id }) => id).join(", "))}`;
  }

  #whyLost(drop: EventOf<"drop">, { to }: EventOf<"send">): string {
    switch (drop.reason) {
      case "fault":
        return blame(drop.fault!);
      case "loss":
        return " by chance";
      case "partition":
        return ` in the network split${blame(drop.fault!)}`;
      case "down":
        return `, because ${laneOf(to)} was down`;
      case "not-listening":
        return `, because ${laneOf(to)} was not waiting for it`;
    }
  }

  #crash(event: EventOf<"crash">): string {
    const node = event.node!;
    if (event.disk === "keep") {
      return `${node} crashed${blame(event.fault)}; its disk lost nothing`;
    }
    const after = new Map(diskAt(this.#trace, node, event.id).map((file) => [file.path, file]));
    const left = (path: string) => after.get(path)?.current ?? null;
    const before = diskAt(this.#trace, node, event.id - 1);
    const unsynced = before.filter((file) => file.current !== file.durable);
    const changed = unsynced.filter((file) => left(file.path) !== file.current);
    const paths = (files: typeof before) => files.map(({ path }) => path).join(", ");
    let lost: string;
    if (unsynced.length === 0) lost = "everything on its disk had been synced";
    else if (changed.length === 0) {
      lost = `${paths(unsynced)} had changes that were not synced, but they survived`;
    } else {
      const allGone = changed.every((file) => left(file.path) === file.durable);
      lost =
        `${paths(changed)} had changes that were not synced, and ` +
        (allGone ? "they are gone" : "only part of them survived");
    }
    return `the power failed on ${node}${blame(event.fault)}; ${lost}`;
  }
}

/** Where to start looking for causes. */
function rootsOf(trace: Trace, { kind, event, linearization }: Violation): number[] {
  if (kind === "linearizability" && linearization !== undefined) {
    return trace.events
      .filter((e) => e.kind === "respond" && e.op === linearization.stuck)
      .map(({ id }) => id);
  }
  if (kind === "eventually" || kind === "linearizability") {
    return [...new Map(trace.events.map(({ node, id }) => [node, id])).values()];
  }
  // The run stopped here, so everything from there on belongs to the step that was judged...
  const [first, ...rest] = trace.events.slice(event);
  const waited =
    first!.kind === "disk-done" && rest.some((e) => e.kind === "resume" && e.node === first!.node);
  if (!waited) return [event, ...rest.map(({ id }) => id)];
  // ...unless its node learned of it after a pause. Then only what followed from it does.
  const step = new Set([event]);
  for (const { id, cause } of rest) if (cause !== null && step.has(cause)) step.add(id);
  return [...step];
}

function follow(
  { events }: Trace,
  roots: readonly number[],
  links: readonly ("cause" | "prev")[],
): Set<number> {
  const seen = new Set<number>();
  const open = [...roots];
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    for (const link of links) {
      const next = events[id]![link];
      if (next !== null) open.push(next);
    }
  }
  return seen;
}

// ---------------------------------------------------------------------------------------------
// Words

function verdict({ kind, name, message }: Violation): string {
  switch (kind) {
    case "invariant":
      return `"${name}" is violated: ${message}`;
    case "eventually":
      return `"${name}" still does not hold at the end: ${message}`;
    case "linearizability":
      return `the answers do not fit together: ${message}`;
    case "exception":
      return `${message} (${name})`;
  }
}

function summarize(trace: Trace, violation: Violation): string {
  const unused = new Set(trace.stats.unusedFaults);
  const faults = trace.plan.faults.filter(({ id }) => !unused.has(id));
  const told =
    faults.length === 0
      ? "Without any injected fault"
      : faults.length <= 3
        ? `After ${list(faults.map(shortName))}`
        : `After ${faults.length} faults`;
  return `${told}, at ${ms(violation.t)}: ${verdict(violation)}`;
}

function shortName(fault: Fault): string {
  switch (fault.kind) {
    case "crash":
      return `a crash of ${fault.node}`;
    case "pause":
      return `a pause of ${fault.node}`;
    case "partition":
      return "a network partition";
    case "clock":
      return `a clock error on ${fault.node}`;
    case "drop":
      return `the loss of ${named(fault.message)}`;
    case "delay":
      return `a delay of ${named(fault.message)}`;
    case "duplicate":
      return `the duplication of ${named(fault.message)}`;
  }
}

/** What a fault of a plan does, as a sentence without a full stop. */
export function describeFault(fault: Fault): string {
  const at = "at" in fault ? `at ${ms(fault.at)}, ` : "";
  switch (fault.kind) {
    case "crash": {
      const what = {
        keep: `${fault.node} crashes, keeping its disk`,
        "lose-unsynced": `the power fails on ${fault.node}, losing what is not synced`,
        torn: `the power fails on ${fault.node}, keeping only part of what is not synced`,
      }[fault.disk];
      const then =
        fault.restartAfter === null
          ? "it stays down"
          : `it starts again ${fault.restartAfter === 0 ? "at once" : `after ${ms(fault.restartAfter)}`}`;
      return `${at}${what}; ${then}`;
    }
    case "pause":
      return `${at}${fault.node} freezes for ${ms(fault.duration)}`;
    case "partition":
      return `${at}${cut(fault, false)}, for ${ms(fault.duration)}`;
    case "clock":
      return `${at}the clock of ${fault.node} ${clock(fault, false)}`;
    case "drop":
      return `${named(fault.message)} is lost`;
    case "delay":
      return `${named(fault.message)} is held up for ${ms(fault.by)}`;
    case "duplicate": {
      const later = fault.by === undefined ? "" : `, the second copy ${ms(fault.by)} later`;
      return `${named(fault.message)} arrives twice${later}`;
    }
  }
}

function cut({ groups, oneWay }: Extract<Fault, { kind: "partition" }>, past: boolean): string {
  return oneWay !== undefined
    ? `messages from ${list(oneWay.from)} no longer ${past ? "reached" : "reach"} ${list(oneWay.to)}`
    : `the network ${past ? "split" : "splits"} into ` +
        (groups ?? []).map((group) => group.join("+")).join(" and ");
}

function clock({ jump, drift }: Extract<Fault, { kind: "clock" }>, past: boolean): string {
  const parts: string[] = [];
  if (jump !== 0) {
    const direction = jump > 0 ? "ahead" : "back";
    parts.push(`${past ? "jumped" : "jumps"} ${direction} by ${ms(Math.abs(jump))}`);
  }
  if (drift !== undefined) {
    const percent = Math.round(Math.abs(drift) * 1e6) / 1e4;
    const speed =
      drift === 0 ? "at the right speed" : `${percent}% too ${drift > 0 ? "fast" : "slow"}`;
    parts.push(`${past ? "ran" : "runs"} ${speed}`);
  }
  return parts.join(" and ") || (past ? "stayed as it was" : "stays as it is");
}

/** `a>b#vote#1` → `the 2nd "vote" from a to b` */
function named(key: string): string {
  // The tag is the user's and may have a "#" in it.
  const [, from = "", to = "", tag = "", n = "0"] = /^([^>]*)>([^#]*)#(.*)#(\d+)$/s.exec(key) ?? [];
  return `the ${ordinal(Number(n) + 1)}"${tag}" from ${party(from)} to ${party(to)}`;
}

/** `alice/op5/2` → `alice (op5, request 2)`. Messages are counted for each address on its own. */
function party(address: string): string {
  const [lane = "", op, request = "1"] = address.split("/");
  if (op === undefined) return lane;
  return `${lane} (${op}${request === "1" ? "" : `, request ${request}`})`;
}

function ordinal(n: number): string {
  if (n === 1) return "first ";
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix} `;
}

/** JSON shows by itself where it begins and ends. Other ways to write a value need brackets. */
function aside(mark: string, value: string): string {
  return /^([{["\d-]|(null|true|false)$)/.test(value) ? `${mark} ${value}` : ` (${value})`;
}

function json(value: Json): string {
  const text = JSON.stringify(value);
  return text.length <= 80 ? text : `${text.slice(0, 77)}...`;
}

function blame(fault: string): string {
  return ` (${fault})`;
}

function ms(value: number): string {
  return `${Math.round(value * 1000) / 1000} ms`;
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join();
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
