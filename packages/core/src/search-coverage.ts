import type { Json } from "./json.ts";
import { hash32 } from "./random.ts";
import type { Trace, TraceEvent } from "./types.ts";

/**
 * What a run went through, as a set of hashes: the abstract state of each node, the combination of
 * all nodes' states, and every three consecutive kinds of event in one lane.
 *
 * Two runs with the same set did much the same thing, as far as a search is concerned.
 */
export function coverageOf(trace: Trace): Set<number> {
  const covered = new Set<number>();
  const states = new Map<string, string>();
  const recent = new Map<string, [string, string]>();
  for (const event of trace.events) {
    const lane = event.node ?? "";
    const [first, second] = recent.get(lane) ?? ["", ""];
    const third = labelOf(event);
    covered.add(hash32(1, `${first}>${second}>${third}`));
    recent.set(lane, [second, third]);

    if (event.kind === "observe") states.set(lane, abstract(event.state));
    else if (event.kind === "crash") states.set(lane, "down");
    else continue;
    covered.add(hash32(2, `${lane}:${states.get(lane)}`));
    const all = [...states].sort(([a], [b]) => (a < b ? -1 : 1));
    covered.add(hash32(3, all.join("|")));
  }
  return covered;
}

function labelOf(event: TraceEvent): string {
  switch (event.kind) {
    case "send":
    case "deliver":
    case "duplicate":
      return `${event.kind} ${event.key.split("#")[1]}`;
    case "drop":
      return `drop ${event.key.split("#")[1]} ${event.reason}`;
    case "disk":
      return event.op;
    default:
      return event.kind;
  }
}

/**
 * Forgets detail that varies without meaning much: exact large numbers, digits in names, all but
 * the size and end of lists. Otherwise every run would look new.
 */
export function abstract(value: Json): string {
  if (typeof value === "number") {
    if (Number.isInteger(value) && Math.abs(value) <= 3) return String(value);
    // The number of binary digits of the integer part.
    const size = 32 - Math.clz32(Math.min(Math.abs(value), 0xffffffff));
    return `${value < 0 ? "-" : ""}~${size}`;
  }
  if (typeof value === "string") return `'${value.slice(0, 40).replace(/\d+/g, "#")}'`;
  if (typeof value !== "object" || value === null) return String(value);
  if (Array.isArray(value)) {
    return value.length === 0 ? "[]" : `[${abstract(value.length)}:${abstract(value.at(-1)!)}]`;
  }
  const object = value as { readonly [key: string]: Json };
  const items = Object.keys(object)
    .sort()
    .map((key) => `${key}=${abstract(object[key]!)}`);
  return `{${items.join()}}`;
}
