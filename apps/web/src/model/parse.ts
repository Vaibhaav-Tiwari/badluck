import type { HistoryEntry, Json, Plan, Trace, TraceEvent, Violation } from "badluck";

/** Data from a file, a link or a sandbox was not what it should be. The message is for people. */
export class BadInput extends Error {}

export const LIMITS = { file: 40_000_000, events: 200_000, depth: 500, list: 20_000 };

type Obj = Record<string, unknown>;

function need(ok: boolean, message: string): asserts ok {
  if (!ok) throw new BadInput(message);
}
const isObject = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => Number.isFinite(value);
const isNames = (value: unknown) => Array.isArray(value) && value.every(isString);

/** Parses JSON of bounded size and depth. */
export function parseJson(text: string, limit = LIMITS.file): unknown {
  need(text.length <= limit, `too large: the limit is ${Math.round(limit / 1e6)} MB`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BadInput("this is not JSON");
  }
  // Everything after this may recurse, so refuse what would exhaust the stack.
  let level: unknown[] = [value];
  for (let depth = 0; level.length > 0; depth++) {
    need(depth <= LIMITS.depth, "nested too deeply");
    const next: unknown[] = [];
    for (const item of level) {
      if (typeof item !== "object" || item === null) continue;
      for (const child of Object.values(item)) {
        if (typeof child === "object" && child !== null) next.push(child);
      }
    }
    level = next;
  }
  return value;
}

/** Checks the shape only. Whether a plan fits a scenario is for the engine to say. */
export function parsePlan(value: unknown): Plan {
  need(isObject(value) && value.version === 1, "not a version 1 plan");
  need(Number.isSafeInteger(value.seed), "the plan has no seed");
  need(value.jitter === "seeded" || value.jitter === "calm", "the plan's jitter is unknown");
  const { ops, faults } = value;
  need(Array.isArray(ops) && ops.length <= LIMITS.list, "the plan has no list of operations");
  for (const op of ops) {
    need(
      isObject(op) && isString(op.id) && isString(op.client) && isNumber(op.at) && "input" in op,
      "the plan has a malformed operation",
    );
  }
  need(Array.isArray(faults) && faults.length <= LIMITS.list, "the plan has no list of faults");
  for (const fault of faults) need(isFault(fault), "the plan has a malformed fault");
  return value as unknown as Plan;
}

function isFault(value: unknown): boolean {
  if (!isObject(value) || !isString(value.id)) return false;
  const optional = (key: string) => value[key] === undefined || isNumber(value[key]);
  switch (value.kind) {
    case "crash":
      return (
        isString(value.node) &&
        isNumber(value.at) &&
        (value.restartAfter === null || isNumber(value.restartAfter)) &&
        ["keep", "lose-unsynced", "torn"].includes(value.disk as string)
      );
    case "pause":
      return isString(value.node) && isNumber(value.at) && isNumber(value.duration);
    case "partition": {
      const { groups, oneWay } = value;
      return (
        isNumber(value.at) &&
        isNumber(value.duration) &&
        (groups === undefined || (Array.isArray(groups) && groups.every(isNames))) &&
        (oneWay === undefined || (isObject(oneWay) && isNames(oneWay.from) && isNames(oneWay.to)))
      );
    }
    case "clock":
      return (
        isString(value.node) && isNumber(value.at) && isNumber(value.jump) && optional("drift")
      );
    case "drop":
      return isString(value.message);
    case "delay":
      return isString(value.message) && isNumber(value.by);
    case "duplicate":
      return isString(value.message) && optional("by");
    default:
      return false;
  }
}

const REASONS = ["fault", "loss", "partition", "down", "not-listening"];
const nullable = (check: (value: unknown) => boolean) => (value: unknown) =>
  value === null || check(value);
const isJson = (value: unknown) => value !== undefined;
const isBoolean = (value: unknown) => typeof value === "boolean";
const oneOf = (names: string[]) => (value: unknown) => names.includes(value as string);

/** Fields each kind of event must have. Events happen in a lane unless listed in `WORLD`. */
const FIELDS: Record<TraceEvent["kind"], Record<string, (value: unknown) => boolean>> = {
  boot: { incarnation: isNumber },
  "timer-set": { fires: isNumber, sleep: isBoolean },
  "timer-fire": {},
  send: {
    key: isString,
    from: isString,
    to: isString,
    tag: isString,
    msg: isJson,
    latency: nullable(isNumber),
    faults: isNames,
  },
  duplicate: { key: isString, latency: isNumber, fault: nullable(isString) },
  drop: { key: isString, reason: oneOf(REASONS), fault: nullable(isString) },
  deliver: { key: isString, from: isString },
  disk: {},
  "disk-done": { error: nullable(isString) },
  observe: { state: isJson },
  log: { text: isString, data: isJson },
  crash: { fault: isString, disk: oneOf(["keep", "lose-unsynced", "torn"]) },
  pause: { fault: isString },
  resume: {},
  partition: { fault: isString },
  "partition-end": { fault: isString },
  clock: { fault: isString, jump: isNumber, drift: isNumber },
  heal: {},
  invoke: { op: isString, input: isJson },
  respond: { op: isString, output: isJson },
  "give-up": { op: isString, reason: isString },
  exception: { name: isString, message: isString },
  end: {},
};
const WORLD = new Set(["partition", "partition-end", "heal", "end"]);
const DISK: Record<string, string[]> = {
  read: ["path"],
  fsync: ["path"],
  remove: ["path"],
  write: ["path", "data"],
  append: ["path", "data"],
  rename: ["path", "to"],
  list: [],
  syncDir: [],
};

/**
 * Accepts a trace from anywhere. Afterwards the debugger can rely on ids, references and field
 * types; strings may still say anything and must be shown as text.
 */
export function parseTrace(value: unknown): Trace {
  need(isObject(value) && value.version === 1, "not a version 1 trace");
  need(isString(value.scenario) && isString(value.hash), "the trace has no name or no hash");
  const { events, history, stats, violation } = value;
  need(Array.isArray(events) && events.length > 0, "the trace has no events");
  need(events.length <= LIMITS.events, `more than ${LIMITS.events} events`);
  let t = 0;
  for (const [id, event] of events.entries()) {
    const wrong = `event ${id} is malformed`;
    need(isObject(event) && event.id === id, wrong);
    need(isNumber(event.t) && event.t >= t, wrong);
    t = event.t;
    for (const reference of [event.cause, event.prev]) {
      need(
        reference === null ||
          (Number.isInteger(reference) && (reference as number) >= 0 && (reference as number) < id),
        wrong,
      );
    }
    need(isString(event.kind) && Object.hasOwn(FIELDS, event.kind), wrong);
    const kind = event.kind as TraceEvent["kind"];
    need(WORLD.has(kind) ? event.node === null : isString(event.node), wrong);
    for (const [field, check] of Object.entries(FIELDS[kind])) need(check(event[field]), wrong);
    if (kind === "disk") {
      need(isString(event.op) && Object.hasOwn(DISK, event.op), wrong);
      for (const field of DISK[event.op]!) need(isString(event[field]), wrong);
    }
  }
  need(Array.isArray(history) && history.length <= LIMITS.list, "the trace has no history");
  for (const entry of history) {
    need(
      isObject(entry) &&
        isString(entry.op) &&
        isString(entry.client) &&
        isNumber(entry.start) &&
        "input" in entry &&
        (entry.status === "ok"
          ? isNumber(entry.end) && "output" in entry
          : entry.status === "unknown" && isString(entry.reason)),
      "the history has a malformed entry",
    );
  }
  need(violation === null || isViolation(violation, events.length), "the violation is malformed");
  need(
    isObject(stats) &&
      ["steps", "time", "sent", "delivered", "dropped"].every((key) => isNumber(stats[key])) &&
      isNames(stats.unusedFaults) &&
      ["ok", "violation", "unknown", null, undefined].includes(stats.linearizability as string),
    "the trace's statistics are malformed",
  );
  return {
    version: 1,
    scenario: value.scenario,
    plan: parsePlan(value.plan),
    events: events as TraceEvent[],
    history: history as HistoryEntry[],
    violation: violation as Violation | null,
    hash: value.hash,
    stats: stats as unknown as Trace["stats"],
  };
}

function isViolation(value: unknown, events: number): boolean {
  return (
    isObject(value) &&
    ["invariant", "eventually", "linearizability", "exception"].includes(value.kind as string) &&
    isString(value.name) &&
    isString(value.message) &&
    isNumber(value.t) &&
    Number.isInteger(value.event) &&
    (value.event as number) >= 0 &&
    (value.event as number) < events
  );
}

export type CaseFile = { scenario: string; plan: Plan; trace: Trace | null };

/** Reads what the command line writes: a trace, or an object holding a plan and maybe a trace. */
export function parseCase(text: string): CaseFile {
  const value = parseJson(text);
  need(isObject(value), "this is not a badluck case");
  if ("events" in value) {
    const trace = parseTrace(value);
    return { scenario: trace.scenario, plan: trace.plan, trace };
  }
  const trace = isObject(value.trace) ? parseTrace(value.trace) : null;
  const plan = trace?.plan ?? parsePlan(value.plan);
  const scenario = value.scenario ?? trace?.scenario;
  need(isString(scenario), "the case does not say which scenario it belongs to");
  return { scenario, plan, trace };
}

export type { Json };
