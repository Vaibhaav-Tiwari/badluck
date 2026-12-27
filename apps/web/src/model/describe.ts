import type { DropReason, Fault, Json, Op, Trace, TraceEvent } from "badluck";
import type { Edit } from "./edits.ts";
import type { EventOf, Message } from "./trace-index.ts";

/** Milliseconds, without digits nobody needs. */
export function formatTime(t: number): string {
  return `${Number(t.toFixed(3))} ms`;
}

/** A value as people would write it down, cut to a length: `role: lock, queue: [a, b]`. */
export function brief(value: Json, limit = 60): string {
  const entries = isRecord(value) ? Object.entries(value) : [];
  return cut(entries.length > 0 ? fields(entries) : plain(value), limit);
}

const isRecord = (value: Json): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fields = (entries: [string, Json][]) =>
  entries.map(([key, value]) => `${key}: ${plain(value)}`).join(", ");

function plain(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(plain).join(", ")}]`;
  if (isRecord(value)) return `{${fields(Object.entries(value))}}`;
  // Quotes stay where the text could be taken for something else, such as "1" or "null".
  if (typeof value === "string" && /^[\p{L}_][\p{L}\p{N}_ .'@/-]*$/u.test(value)) {
    if (!/^(null|true|false)$/.test(value) && value === value.trim()) return value;
  }
  return JSON.stringify(value) ?? "";
}

/** The contents of a message whose type has been said already. */
function contents(tag: string, msg: Json): string {
  if (!isRecord(msg) || msg.type !== tag) return ` (${brief(msg)})`;
  const { type: _, ...rest } = msg;
  return Object.keys(rest).length === 0 ? "" : ` (${brief(rest)})`;
}

/** Requests that never got an answer, as a sentence. Checks may well hold without one. */
export function unanswered({ history }: Trace): string {
  const open = history.filter(({ status }) => status !== "ok");
  if (open.length === 0) return "";
  if (open.length > 3) return `${open.length} of ${history.length} requests got no answer.`;
  const names = open.map(({ client, op }) => `${client}'s ${op}`);
  return `${names.join(" and ")} got no answer.`;
}

/** How a run without a violation ended, in one line. */
export function noCheckFailed(trace: Trace): string {
  const open = unanswered(trace);
  return open === "" ? "no check failed" : `no check failed, but ${open.slice(0, -1)}`;
}

const cut = (text: string, limit = 80) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

const DROPPED: Record<DropReason, string> = {
  fault: "is lost on the way",
  loss: "is lost by chance",
  partition: "is lost: the network is cut",
  down: "is lost: nobody is up to receive it",
  "not-listening": "arrives, but nobody is waiting for it",
};

const CRASHED = {
  keep: "the process dies; the disk keeps everything",
  "lose-unsynced": "the power fails; unsynced data is gone",
  torn: "the power fails during a write; of unsynced data, some may survive",
};

/** What an event says about its lane, as the rest of a sentence that starts with the lane's name. */
export function describeEvent(trace: Trace, event: TraceEvent): string {
  switch (event.kind) {
    case "boot":
      return event.incarnation === 0 ? "starts" : `starts again (life ${event.incarnation + 1})`;
    case "timer-set":
      return event.sleep
        ? `sleeps until ${formatTime(event.fires)}`
        : `sets a timer that ends at ${formatTime(event.fires)}`;
    case "timer-fire":
      return "timer fires";
    case "send":
      return `sends ${event.tag} to ${laneName(event.to)}${contents(event.tag, event.msg)}`;
    case "duplicate":
      return `${tagOf(event.key)} is put on the wire a second time`;
    case "drop":
      return `${tagOf(event.key)} ${DROPPED[event.reason]}`;
    case "deliver":
      return `receives ${tagOf(event.key)} from ${laneName(event.from)}`;
    case "disk":
      return describeDisk(event);
    case "disk-done": {
      const op = event.cause === null ? undefined : trace.events[event.cause];
      const failed = event.error === null ? "" : `: ${cut(event.error)}`;
      if (op?.kind !== "disk") return `disk operation ends${failed}`;
      if (failed) return `${op.op} fails${failed}`;
      if (op.op === "fsync") return `${op.path} is now on the disk`;
      if (op.op === "syncDir") return "the directory is now on the disk";
      return `${op.op}${"path" in op ? ` ${op.path}` : ""} returns`;
    }
    case "observe":
      return `now has ${brief(event.state)}`;
    case "log":
      return `logs "${cut(event.text)}"${event.data === null ? "" : ` ${brief(event.data)}`}`;
    case "crash":
      return `crashes: ${CRASHED[event.disk]}`;
    case "pause":
      return "freezes";
    case "resume":
      return "wakes up and catches up";
    case "partition":
      return "the network is cut";
    case "partition-end":
      return isCut(trace, event.id)
        ? "one cut in the network is mended, but not the only one"
        : "the network is whole again";
    case "clock":
      return describeClock(event.jump, event.drift === 0 ? undefined : event.drift);
    case "heal":
      return "the world heals: no more bad luck from here on";
    case "invoke":
      return event.input === null
        ? `starts ${event.op}`
        : `starts ${event.op} (${brief(event.input)})`;
    case "respond":
      return `finishes ${event.op}: ${brief(event.output)}`;
    case "give-up":
      return `gives up on ${event.op}: ${cut(event.reason)}`;
    case "exception":
      return `throws ${event.name}: ${cut(event.message)}`;
    case "end":
      return "the run ends";
  }
}

function describeDisk(event: EventOf<"disk">): string {
  switch (event.op) {
    case "write":
      return `writes ${event.path}, not yet synced`;
    case "append":
      return `appends to ${event.path}, not yet synced`;
    case "rename":
      return `renames ${event.path} to ${event.to}, not yet synced`;
    case "remove":
      return `removes ${event.path}, not yet synced`;
    case "read":
      return `reads ${event.path}`;
    case "fsync":
      return `starts to sync ${event.path}`;
    case "syncDir":
      return "starts to sync the directory";
    case "list":
      return "lists its files";
  }
}

/** Whether some partition is in force right after an event. */
function isCut(trace: Trace, id: number): boolean {
  const open = new Set<number>();
  for (const event of trace.events.slice(0, id + 1)) {
    if (event.kind === "partition") open.add(event.id);
    else if (event.kind === "partition-end") open.delete(event.cause ?? -1);
  }
  return open.size > 0;
}

/** The whole sentence, with who it is about. */
export function sentenceOf(trace: Trace, event: TraceEvent): string {
  const text = describeEvent(trace, event);
  return event.node === null
    ? text.charAt(0).toUpperCase() + text.slice(1)
    : `${event.node} ${text}`;
}

/** Things going wrong, as opposed to things happening. */
export function isTrouble(event: TraceEvent): boolean {
  switch (event.kind) {
    case "crash":
    case "pause":
    case "partition":
    case "clock":
    case "exception":
      return true;
    case "drop":
      return event.reason !== "not-listening";
    case "duplicate":
      return true;
    case "send":
      return event.faults.length > 0;
    default:
      return false;
  }
}

/** One misfortune of a plan, as a sentence without a full stop. */
export function describeFault(fault: Fault): string {
  switch (fault.kind) {
    case "crash": {
      const how = {
        keep: "process dies",
        "lose-unsynced": "power fails",
        torn: "power fails mid-write",
      }[fault.disk];
      const then =
        fault.restartAfter === null
          ? "and it stays down"
          : `back after ${formatTime(fault.restartAfter)}`;
      return `${fault.node}: ${how} at ${formatTime(fault.at)}, ${then}`;
    }
    case "pause":
      return `${fault.node}: freezes at ${formatTime(fault.at)} for ${formatTime(fault.duration)}`;
    case "partition": {
      const between = fault.oneWay
        ? `${fault.oneWay.from.join(", ")} cannot reach ${fault.oneWay.to.join(", ")}`
        : `network splits into ${(fault.groups ?? []).map((g) => g.join(", ")).join(" and ")}`;
      return `${between} at ${formatTime(fault.at)} for ${formatTime(fault.duration)}`;
    }
    case "clock":
      return `${fault.node}: ${describeClock(fault.jump, fault.drift)} at ${formatTime(fault.at)}`;
    case "drop":
      return `${describeKey(fault.message)} is lost`;
    case "delay":
      return `${describeKey(fault.message)} is ${formatTime(fault.by)} late`;
    case "duplicate":
      return `${describeKey(fault.message)} arrives twice${
        fault.by === undefined ? "" : `, ${formatTime(fault.by)} apart`
      }`;
  }
}

export function describeOp(op: Op): string {
  return `${op.client}${op.input === null ? "" : ` (${brief(op.input, 40)})`} at ${formatTime(op.at)}`;
}

export function describeEdit(edit: Edit, trace: Trace): string {
  if (edit.kind === "add-fault") return describeFault(edit.fault);
  if (edit.kind === "remove-fault") {
    const fault = trace.plan.faults.find((f) => f.id === edit.id);
    return `without “${fault === undefined ? edit.id : describeFault(fault)}”`;
  }
  const op = trace.plan.ops.find((o) => o.id === edit.id);
  return `without “${op === undefined ? edit.id : describeOp(op)}”`;
}

/** `n1>n2#copy#3` → `4th copy from n1 to n2`. Keys may come from a file, so anything goes. */
export function describeKey(key: string): string {
  const match = /^([^>]+)>([^#]+)#(.*)#(\d+)$/s.exec(key);
  if (match === null) return `message ${cut(key)}`;
  const [, from, to, tag, n] = match;
  const which = n === "0" ? "" : `${ordinal(Number(n) + 1)} `;
  return `${which}${cut(tag!, 30)} from ${party(from!)} to ${party(to!)}`;
}

/** What became of a message, as the rest of a sentence that starts with its name. */
export function describeOutcome(trace: Trace, message: Message): string {
  const [first] = message.arrivals;
  const latency = first === undefined ? "" : ` after ${formatTime(first.t - message.t)}`;
  if (first === undefined || first.outcome === "in-flight") {
    // The only way to arrive without being handled is to find the receiver frozen.
    return first !== undefined && first.t < trace.stats.time
      ? `waits for ${cut(message.to, 30)} to wake up`
      : "is still on its way at the end";
  }
  if (first.outcome === "dropped") return DROPPED[first.reason ?? "fault"];
  return message.arrivals.length > 1
    ? `arrives ${message.arrivals.length} times, first${latency}`
    : `arrives${latency}`;
}

const laneName = (address: string) => cut(address.split("/", 1)[0] ?? address, 30);

/** Messages of clients are counted per request, so a number alone would not say which it is. */
function party(address: string): string {
  const [lane, op, request] = address.split("/").map((part) => cut(part, 30));
  if (op === undefined) return lane!;
  const which = request === undefined || request === "1" ? "" : `, request ${request}`;
  return `${lane} (${op}${which})`;
}

function tagOf(key: string): string {
  return cut(/#(.*)#\d+$/s.exec(key)?.[1] ?? key, 30);
}

function describeClock(jump: number, drift: number | undefined): string {
  const parts: string[] = [];
  if (jump !== 0)
    parts.push(`jumps ${jump > 0 ? "ahead" : "back"} by ${formatTime(Math.abs(jump))}`);
  if (drift !== undefined) parts.push(`starts to run ${percent(drift)}`);
  return `clock ${parts.join(" and ") || "stays as it is"}`;
}

function percent(drift: number): string {
  if (drift === 0) return "at the right speed";
  return `${Number((Math.abs(drift) * 100).toFixed(2))}% ${drift > 0 ? "fast" : "slow"}`;
}

function ordinal(n: number): string {
  const rest = n % 100;
  const suffix = rest >= 11 && rest <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}
