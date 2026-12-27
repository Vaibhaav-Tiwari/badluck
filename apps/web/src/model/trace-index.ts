import { type DropReason, type Json, laneOf, type Trace, type TraceEvent } from "badluck";

export type EventOf<K extends TraceEvent["kind"]> = Extract<TraceEvent, { kind: K }>;

export interface Lane {
  id: string;
  kind: "client" | "node";
  /** Ids, ascending. */
  events: number[];
}

/** One copy of a message reaching its end, whatever that was. */
export interface Arrival {
  /** The `deliver` or `drop` event; `null` if the run stopped first. */
  event: number | null;
  /** When it arrived, or would have. */
  t: number;
  outcome: "delivered" | "dropped" | "in-flight";
  reason: DropReason | null;
  /** Which end of the wire it was lost at. */
  side: "sender" | "receiver";
}

export interface Message {
  key: string;
  tag: string;
  /** Lanes, not addresses. */
  from: string;
  to: string;
  send: number;
  t: number;
  arrivals: Arrival[];
}

/** A stretch of a lane during which the node was not running. */
export interface Span {
  kind: "down" | "paused";
  lane: string;
  start: number;
  /** `null` if it lasted until the run stopped. */
  end: number | null;
  t0: number;
  t1: number;
}

export interface Partition {
  fault: string;
  start: number;
  end: number | null;
  t0: number;
  t1: number;
  groups: string[][];
  oneWay: boolean;
}

export interface Operation {
  op: string;
  client: string;
  input: Json;
  status: "ok" | "unknown";
  /** The answer, or why there is none. */
  result: Json;
  invoke: number;
  end: number | null;
  t0: number;
  t1: number | null;
}

export interface NodeAt {
  up: boolean;
  paused: boolean;
  incarnation: number;
  state: Json;
  /** The `observe` event `state` comes from. */
  observed: number | null;
  /** The `observe` event before that one, in the same life. */
  before: number | null;
}

export interface TraceIndex {
  trace: Trace;
  lanes: Lane[];
  laneIndex: ReadonlyMap<string, number>;
  messages: Message[];
  /** Any event of a message's journey → position in `messages`. */
  messageOf: ReadonlyMap<number, number>;
  spans: Span[];
  partitions: Partition[];
  operations: Operation[];
  nodeAt(node: string, event: number): NodeAt;
}

const NOWHERE: NodeAt = {
  up: false,
  paused: false,
  incarnation: 0,
  state: null,
  observed: null,
  before: null,
};

/** Everything the debugger looks up repeatedly, computed in one pass over the trace. */
export function indexTrace(trace: Trace): TraceIndex {
  const { events, plan } = trace;
  const endOfRun = trace.stats.time;
  const nodes = new Set<string>();
  const clients = new Set<string>();
  const byLane = new Map<string, number[]>();
  const messages: Message[] = [];
  const messageOf = new Map<number, number>();
  const expected: number[][] = [];
  const spans: Span[] = [];
  const openSpan = new Map<string, Span>();
  const partitions: Partition[] = [];
  const operations: Operation[] = [];
  const running = new Map<string, Operation>();
  /** Per node: the events after which its status differs, and that status. */
  const timelines = new Map<string, { ids: number[]; at: NodeAt[] }>();

  const update = (node: string, id: number, change: Partial<NodeAt>) => {
    let line = timelines.get(node);
    if (line === undefined) {
      line = { ids: [], at: [] };
      timelines.set(node, line);
    }
    line.at.push({ ...(line.at.at(-1) ?? NOWHERE), ...change });
    line.ids.push(id);
  };
  const close = (lane: string, event: TraceEvent) => {
    const span = openSpan.get(lane);
    if (span === undefined) return;
    span.end = event.id;
    span.t1 = event.t;
    openSpan.delete(lane);
  };
  const open = (kind: Span["kind"], lane: string, event: TraceEvent) => {
    const span: Span = { kind, lane, start: event.id, end: null, t0: event.t, t1: endOfRun };
    spans.push(span);
    openSpan.set(lane, span);
  };

  for (const event of events) {
    const { id, t, node } = event;
    if (node !== null) {
      const list = byLane.get(node);
      if (list === undefined) byLane.set(node, [id]);
      else list.push(id);
    }
    switch (event.kind) {
      case "boot":
        nodes.add(node!);
        close(node!, event);
        update(node!, id, { ...NOWHERE, up: true, incarnation: event.incarnation });
        break;
      case "crash":
        close(node!, event);
        open("down", node!, event);
        update(node!, id, { up: false, paused: false, state: null, observed: null, before: null });
        break;
      case "pause":
        // A second pause may prolong the first; it is still one stretch of silence.
        if (!openSpan.has(node!)) open("paused", node!, event);
        update(node!, id, { paused: true });
        break;
      case "resume":
        close(node!, event);
        update(node!, id, { paused: false });
        break;
      case "observe": {
        const last = timelines.get(node!)?.at.at(-1);
        update(node!, id, { state: event.state, observed: id, before: last?.observed ?? null });
        break;
      }
      case "partition": {
        const fault = plan.faults.find((f) => f.id === event.fault);
        const { groups, oneWay } = fault?.kind === "partition" ? fault : {};
        partitions.push({
          fault: event.fault,
          start: id,
          end: null,
          t0: t,
          t1: endOfRun,
          groups: oneWay === undefined ? (groups ?? []) : [oneWay.from, oneWay.to],
          oneWay: oneWay !== undefined,
        });
        break;
      }
      case "partition-end": {
        const partition = partitions.find((p) => p.start === event.cause);
        if (partition !== undefined) [partition.end, partition.t1] = [id, t];
        break;
      }
      case "send":
        messageOf.set(id, messages.length);
        messages.push({
          key: event.key,
          tag: event.tag,
          from: node!,
          to: laneOf(event.to),
          send: id,
          t,
          arrivals: [],
        });
        expected.push(event.latency === null ? [] : [t + event.latency]);
        break;
      case "duplicate":
      case "deliver":
      case "drop": {
        const position = messageOf.get(event.cause ?? -1);
        if (position === undefined) break;
        messageOf.set(id, position);
        if (event.kind === "duplicate") {
          expected[position]!.push(t + event.latency);
          break;
        }
        const message = messages[position]!;
        const dropped = event.kind === "drop";
        const send = events[message.send] as EventOf<"send">;
        message.arrivals.push({
          event: id,
          t,
          outcome: dropped ? "dropped" : "delivered",
          reason: dropped ? event.reason : null,
          side: send.latency === null ? "sender" : "receiver",
        });
        break;
      }
      case "invoke": {
        clients.add(node!);
        const operation: Operation = {
          op: event.op,
          client: node!,
          input: event.input,
          status: "unknown",
          result: "still running",
          invoke: id,
          end: null,
          t0: t,
          t1: null,
        };
        operations.push(operation);
        running.set(event.op, operation);
        break;
      }
      case "respond":
      case "give-up": {
        const operation = running.get(event.op);
        if (operation === undefined) break;
        operation.end = id;
        if (event.kind === "respond") {
          operation.status = "ok";
          operation.result = event.output;
          operation.t1 = t;
        } else {
          operation.result = event.reason;
        }
        break;
      }
    }
  }

  // Copies that had not arrived when the run stopped. Earlier ones are matched first.
  for (const [position, message] of messages.entries()) {
    const times = expected[position]!.sort((a, b) => a - b).slice(message.arrivals.length);
    for (const t of times) {
      message.arrivals.push({
        event: null,
        t: Math.round(t * 1000) / 1000,
        outcome: "in-flight",
        reason: null,
        side: "receiver",
      });
    }
  }

  // A run can stop before everybody has booted, or before a client's first operation.
  for (const fault of plan.faults) if ("node" in fault) nodes.add(fault.node);
  for (const { to } of messages) if (!clients.has(to)) nodes.add(to);
  for (const lane of byLane.keys()) if (!nodes.has(lane)) clients.add(lane);

  const lane = (kind: Lane["kind"]) => (id: string) => ({ id, kind, events: byLane.get(id) ?? [] });
  const lanes = [
    ...[...clients].sort().map(lane("client")),
    ...[...nodes].sort().map(lane("node")),
  ];

  return {
    trace,
    lanes,
    laneIndex: new Map(lanes.map(({ id }, i) => [id, i])),
    messages,
    messageOf,
    spans,
    partitions,
    operations,
    nodeAt(node, event) {
      const line = timelines.get(node);
      if (line === undefined) return NOWHERE;
      return line.at[lastAtMost(line.ids, event)] ?? NOWHERE;
    },
  };
}

/** Position of the last element ≤ `value` in an ascending list, or -1. */
export function lastAtMost(sorted: ArrayLike<number>, value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! <= value) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
