import { explain, laneOf, type Trace, type TraceEvent } from "badluck";

export interface DiagramOptions {
  /** Columns available. Default 100. */
  width?: number;
  /** Rows at most, not counting the header. Default 40. */
  maxRows?: number;
}

/** What a character of the diagram is, for colouring. */
export type Paint = (text: string, role: "bad" | "good" | "dim") => string;

type Send = Extract<TraceEvent, { kind: "send" }>;
type LaneState = "up" | "down" | "paused";

const LINE: Record<LaneState, string> = { up: "│", down: " ", paused: "┆" };

/**
 * Time goes down, each node and client has a column, and arrows are messages at the moment they
 * arrive or are lost.
 */
export function diagram(
  trace: Trace,
  options: DiagramOptions = {},
  paint: Paint = (text) => text,
): string {
  const { width = 100, maxRows = 40 } = options;
  const clients = [...new Set(trace.plan.ops.map((op) => op.client))].sort();
  const nodes = [...new Set(trace.events.flatMap((e) => (e.kind === "boot" ? [e.node!] : [])))];
  const lanes = [...clients, ...nodes.sort()];
  if (lanes.length === 0) return "";

  const rows = trace.events.filter(isVisible);
  const chosen = choose(trace, rows, maxRows);
  const times = [...chosen, ...(trace.violation === null ? [] : [trace.violation])];
  const timeWidth = Math.max(2, ...times.map(({ t }) => String(t).length));
  const labels = rows.flatMap((e) => ("key" in e ? [tagOf(e.key).length + 5] : []));
  const wanted = Math.max(8, ...lanes.map((lane) => lane.length + 2), Math.min(16, ...max(labels)));
  // Leave some room for notes on the right.
  const available = Math.floor((width - timeWidth - 24) / lanes.length);
  const step = Math.max(4, Math.min(wanted, available));
  const noteAt = timeWidth + 2 + step * (lanes.length - 1) + 3;
  const noteWidth = Math.max(12, width - noteAt);

  const state = new Map<string, LaneState>(lanes.map((lane) => [lane, "up"]));
  const canvas = () => {
    const cells = Array.from({ length: step * (lanes.length - 1) + 1 }, () => " ");
    lanes.forEach((lane, i) => {
      cells[i * step] = LINE[state.get(lane)!];
    });
    return cells;
  };
  const line = (t: string, cells: string, note: string) =>
    `${t.padStart(timeWidth)}  ${cells}  ${clip(note, noteWidth)}`.trimEnd();

  const header = lanes.map((lane, i) =>
    i === lanes.length - 1 ? lane : clip(lane, step - 1).padEnd(step),
  );
  const out = [paint(line("ms", header.join(""), ""), "dim")];
  const shown = new Set(chosen);
  let skipped = 0;
  for (const event of rows) {
    applyState(state, event);
    if (!shown.has(event)) {
      skipped++;
      continue;
    }
    if (skipped > 0) out.push(paint(line("⋮", canvas().join(""), `${skipped} not shown`), "dim"));
    skipped = 0;
    const cells = canvas();
    const role = draw(trace, event, cells, (lane) => lanes.indexOf(lane) * step);
    const text = line(String(event.t), cells.join(""), noteOn(trace, event));
    out.push(role === null ? text : paint(text, role));
  }
  if (skipped > 0) out.push(paint(line("⋮", canvas().join(""), `${skipped} not shown`), "dim"));
  // An exception is an event, and has its own row.
  if (trace.violation !== null && trace.violation.kind !== "exception") {
    const { t, kind, name } = trace.violation;
    const what = {
      invariant: `"${name}" is violated`,
      eventually: `"${name}" does not hold`,
      linearizability: "not linearizable",
    }[kind];
    out.push(paint(line(String(t), canvas().join(""), `✗ ${what}`), "bad"));
  }
  return out.join("\n");
}

function max(values: number[]): number[] {
  return values.length === 0 ? [] : [Math.max(...values)];
}

function isVisible(event: TraceEvent): boolean {
  switch (event.kind) {
    case "deliver":
    case "drop":
    case "crash":
    case "pause":
    case "resume":
    case "partition":
    case "partition-end":
    case "clock":
    case "invoke":
    case "respond":
    case "give-up":
    case "exception":
      return true;
    case "boot":
      return event.incarnation > 0;
    default:
      return false;
  }
}

/** Rows shown before and after one that matters, as in a diff. */
const CONTEXT = 4;

/** If there are too many rows, those that matter to the explanation, and then their neighbours. */
function choose(trace: Trace, rows: TraceEvent[], maxRows: number): TraceEvent[] {
  if (rows.length <= maxRows) return rows;
  const matters = new Set(explain(trace, { maxSteps: maxRows }).steps.map(({ event }) => event));
  const first = rows.flatMap(({ id }, i) => (matters.has(id) ? [i] : [])).slice(-maxRows);
  // Not every violation has a row that led to it. The end of the run is always of interest then.
  if (first.length === 0) first.push(rows.length - 1);
  const kept = new Set(first);
  for (let distance = 1; distance <= CONTEXT; distance++) {
    for (const i of [...first].reverse()) {
      for (const near of [i - distance, i + distance]) {
        if (kept.size < maxRows && rows[near] !== undefined) kept.add(near);
      }
    }
  }
  return rows.filter((_, i) => kept.has(i));
}

function applyState(state: Map<string, LaneState>, event: TraceEvent): void {
  if (event.node === null) return;
  if (event.kind === "crash") state.set(event.node, "down");
  else if (event.kind === "boot" || event.kind === "resume") state.set(event.node, "up");
  else if (event.kind === "pause") state.set(event.node, "paused");
}

function draw(
  trace: Trace,
  event: TraceEvent,
  cells: string[],
  x: (lane: string) => number,
): "bad" | "good" | "dim" | null {
  switch (event.kind) {
    case "deliver":
    case "drop": {
      const sent = trace.events[event.cause!] as Send;
      const from = x(laneOf(sent.from));
      const to = x(laneOf(sent.to));
      if (from === to) cells[to] = event.kind === "drop" ? "✗" : "●";
      else arrow(cells, from, to, sent.tag, event.kind === "drop" ? "✗" : null);
      return event.kind === "drop" ? "bad" : null;
    }
    case "crash":
    case "exception":
      cells[x(event.node!)] = "✗";
      return "bad";
    case "boot":
    case "resume":
      cells[x(event.node!)] = "○";
      return "good";
    case "pause":
    case "clock":
      cells[x(event.node!)] = "◌";
      return "bad";
    case "partition":
      return "bad";
    case "partition-end":
      return "good";
    case "invoke":
      cells[x(event.node!)] = "┬";
      return null;
    case "respond":
    case "give-up":
      cells[x(event.node!)] = "┴";
      return null;
    default:
      return null;
  }
}

function arrow(cells: string[], from: number, to: number, tag: string, lost: string | null): void {
  const direction = to > from ? 1 : -1;
  for (let i = from + direction; i !== to; i += direction) cells[i] = "─";
  const left = Math.min(from, to) + 2;
  const room = Math.abs(to - from) - 3;
  const label = clip(tag, room);
  const start = left + Math.max(0, Math.floor((room - label.length) / 2));
  for (const [i, char] of [...label].entries()) cells[start + i] = char;
  cells[to - direction] = lost ?? (direction > 0 ? "▶" : "◀");
}

function noteOn(trace: Trace, event: TraceEvent): string {
  switch (event.kind) {
    case "invoke":
      return `${event.op} starts${event.input === null ? "" : ` ${JSON.stringify(event.input)}`}`;
    case "respond":
      return `${event.op} done${event.output === null ? "" : ` → ${JSON.stringify(event.output)}`}`;
    case "give-up":
      return `${event.op} gives up: ${event.reason}`;
    case "deliver": {
      const { faults } = trace.events[event.cause!] as Send;
      return faults.length === 0 ? "" : faults.join(", ");
    }
    case "drop":
      return (
        event.fault ??
        { loss: "lost", down: "down", "not-listening": "nobody listens" }[event.reason as string] ??
        event.reason
      );
    case "crash":
      return `${event.node} crashes (${event.fault})`;
    case "boot":
      return `${event.node} restarts`;
    case "pause":
      return `${event.node} freezes (${event.fault})`;
    case "resume":
      return `${event.node} wakes up`;
    case "partition":
      return `network splits (${event.fault})`;
    case "partition-end":
      return `network split over (${event.fault})`;
    case "clock":
      return `${event.node}'s clock changes (${event.fault})`;
    case "exception":
      return `${event.name}: ${event.message}`;
    default:
      return "";
  }
}

function tagOf(key: string): string {
  return key.split("#")[1] ?? "";
}

function clip(text: string, length: number): string {
  if (length <= 0) return "";
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}
