import type { TraceEvent } from "badluck";
import type { Past } from "./causality.ts";
import { formatTime, isTrouble } from "./describe.ts";
import type { Scale } from "./scale.ts";
import type { Lane, Message, TraceIndex } from "./trace-index.ts";
import type { View } from "./view.ts";

/** What to draw, in pixels. Pure data, so that level of detail can be tested without a canvas. */
export interface Scene {
  width: number;
  height: number;
  lanes: { id: string; kind: Lane["kind"]; y: number }[];
  ticks: { x: number; label: string }[];
  glyphs: Glyph[];
  lines: Line[];
  spans: { kind: "down" | "paused"; y: number; x1: number; x2: number; open: boolean }[];
  tears: Tear[];
  operations: OperationBar[];
  /** Where the world healed, if visible. */
  heal: number | null;
  /** Too much is visible to follow single messages: show where there is much and where little. */
  dense: boolean;
  /** Where the violation was seen, if visible. */
  violation: { x: number; y: number | null } | null;
  /** x of an event, whether visible or not. */
  xOf(event: number): number;
}

export type GlyphShape =
  | "start"
  | "crash"
  | "pause"
  | "resume"
  | "clock"
  | "exception"
  | "observe"
  | "disk"
  | "sync"
  | "invoke"
  | "respond"
  | "give-up"
  | "send"
  | "deliver"
  | "lost"
  | "tick";

export interface Glyph {
  event: number;
  shape: GlyphShape;
  x: number;
  y: number;
  /** Events this glyph stands for, when there is no room for each. */
  count: number;
  trouble: boolean;
  lit: boolean;
}

export interface Line {
  /** Position in `index.messages`. */
  message: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  outcome: "delivered" | "dropped" | "in-flight";
  trouble: boolean;
  lit: boolean;
  /** Messages this line stands for. */
  count: number;
  label: string | null;
}

/** A partition: torn edges in time, and which lanes are cut from their neighbour. */
export interface Tear {
  x1: number;
  x2: number;
  /** Heights at which to draw the cut. */
  between: number[];
  oneWay: boolean;
}

export interface OperationBar {
  operation: number;
  x1: number;
  x2: number;
  y: number;
  /** Stacking level: operations of one client can overlap. */
  level: number;
  status: "ok" | "unknown";
  lit: boolean;
  label: string;
}

export interface SceneOptions {
  width: number;
  laneHeight: number;
  view: View;
  /** Events to show in full; `null` for all. */
  past: Past | null;
}

/** Room above the first lane for the time axis. */
export const AXIS = 30;
/** With more lines than this per 100 pixels, only their density can be shown. */
const DENSE = 45;
/** Pixels a routine glyph needs for itself. Closer ones are merged. */
const GLYPH_GAP = 6;
/** Lines ending within the same few pixels look like one line, and are drawn as one. */
const LINE_GRID = 4;
const LABEL_WIDTH = 6.2;

const SHAPES: Partial<Record<TraceEvent["kind"], GlyphShape>> = {
  boot: "start",
  crash: "crash",
  pause: "pause",
  resume: "resume",
  clock: "clock",
  exception: "exception",
  observe: "observe",
  disk: "disk",
  invoke: "invoke",
  respond: "respond",
  "give-up": "give-up",
  send: "send",
  deliver: "deliver",
  drop: "lost",
};

function shapeOf(event: TraceEvent, events: readonly TraceEvent[]): GlyphShape {
  if (event.kind === "disk-done" && event.error === null) {
    const op = events[event.cause ?? -1];
    // Only syncs put anything on the platter, which is what one looks for.
    if (op?.kind === "disk" && (op.op === "fsync" || op.op === "syncDir")) return "sync";
  }
  return SHAPES[event.kind] ?? "tick";
}

/** Drawn over their neighbours when merging, and never merged away themselves. */
const MAJOR = new Set<GlyphShape>(["crash", "pause", "clock", "exception"]);

export function laneY(position: number, laneHeight: number): number {
  return AXIS + laneHeight * (position + 0.5);
}

export function sceneHeight(lanes: number, laneHeight: number): number {
  return AXIS + laneHeight * lanes + 6;
}

export function buildScene(index: TraceIndex, scale: Scale, options: SceneOptions): Scene {
  const { width, laneHeight, view, past } = options;
  const { events, violation } = index.trace;
  const perUnit = width / view.span;
  const px = (x: number) => (x - view.from) * perUnit;
  const xOf = (event: number) => px(scale.ofEvent(event));
  const isLit = (event: number) => past === null || past.has(event);
  const yOf = (lane: string) => laneY(index.laneIndex.get(lane) ?? 0, laneHeight);
  const margin = 12;
  const first = scale.eventAt(view.from - margin / perUnit);
  const last = scale.eventAt(view.from + view.span + margin / perUnit);
  const visible = (x1: number, x2: number) => x2 >= -margin && x1 <= width + margin;

  // Glyphs: the first in a stretch of a lane stands for the rest, unless something matters more.
  const glyphs: Glyph[] = [];
  const latest = new Map<string, Glyph>();
  for (let id = first; id <= last; id++) {
    const event = events[id]!;
    if (event.node === null) continue;
    const x = xOf(id);
    if (!visible(x, x)) continue;
    const shape = shapeOf(event, events);
    const lit = isLit(id);
    const trouble = isTrouble(event) && shape !== "send";
    const major = MAJOR.has(shape) || (event.kind === "boot" && event.incarnation > 0);
    const near = latest.get(event.node);
    if (near !== undefined && x - near.x < GLYPH_GAP && !major) {
      near.count++;
      near.lit ||= lit;
      // A drop between routine events must not vanish among them.
      if (trouble && !near.trouble && !MAJOR.has(near.shape)) {
        near.shape = shape;
        near.trouble = true;
        near.event = id;
      }
      continue;
    }
    const glyph = { event: id, shape, x, y: yOf(event.node), count: 1, trouble, lit };
    glyphs.push(glyph);
    latest.set(event.node, glyph);
  }

  const lines = makeLines(index, scale, px, xOf, isLit, yOf, visible, laneHeight);
  const dense = lines.length > (DENSE * width) / 100;
  if (!dense) labelLines(index, lines);
  return {
    width,
    height: sceneHeight(index.lanes.length, laneHeight),
    lanes: index.lanes.map(({ id, kind }, i) => ({ id, kind, y: laneY(i, laneHeight) })),
    ticks: makeTicks(index, scale, view, px, width, first, last),
    glyphs,
    lines,
    dense,
    spans: index.spans.flatMap((span) => {
      const x1 = xOf(span.start);
      const x2 = span.end === null ? width : xOf(span.end);
      if (!visible(x1, x2)) return [];
      return { kind: span.kind, y: yOf(span.lane), x1, x2, open: span.end === null };
    }),
    tears: index.partitions.flatMap((partition) => {
      const x1 = xOf(partition.start);
      const x2 = partition.end === null ? width : xOf(partition.end);
      if (!visible(x1, x2)) return [];
      const { oneWay } = partition;
      return { x1, x2, oneWay, between: cuts(index.lanes, partition.groups, laneHeight) };
    }),
    operations: makeOperations(index, xOf, isLit, yOf, width, visible),
    heal: findHeal(events, first, last, xOf),
    violation:
      violation === null
        ? null
        : {
            x: xOf(events.length - 1),
            y: events[violation.event]!.node === null ? null : yOf(events[violation.event]!.node!),
          },
    xOf,
  };
}

function findHeal(
  events: readonly TraceEvent[],
  first: number,
  last: number,
  xOf: (event: number) => number,
): number | null {
  for (let id = last; id >= first; id--) if (events[id]!.kind === "heal") return xOf(id);
  return null;
}

/** Heights between adjacent lanes that are in different groups. */
function cuts(lanes: readonly Lane[], groups: readonly string[][], laneHeight: number): number[] {
  const side = lanes.map(({ id }) => groups.findIndex((group) => group.includes(id)));
  const between: number[] = [];
  let above = -1;
  for (const [i, group] of side.entries()) {
    if (group === -1) continue;
    if (above !== -1 && side[above] !== group) {
      between.push((laneY(above, laneHeight) + laneY(i, laneHeight)) / 2);
    }
    above = i;
  }
  return between;
}

function makeLines(
  index: TraceIndex,
  scale: Scale,
  px: (x: number) => number,
  xOf: (event: number) => number,
  isLit: (event: number) => boolean,
  yOf: (lane: string) => number,
  visible: (x1: number, x2: number) => boolean,
  laneHeight: number,
): Line[] {
  const { events } = index.trace;
  const merged = new Map<string, Line>();
  const lines: Line[] = [];
  const add = (message: Message, position: number) => {
    const x1 = xOf(message.send);
    const y1 = yOf(message.from);
    for (const arrival of message.arrivals) {
      const { event, outcome, reason, side } = arrival;
      let x2 = event === null ? px(scale.ofTime(arrival.t)) : xOf(event);
      let y2 = yOf(message.to);
      if (outcome === "dropped" && side === "sender") {
        // It left and got nowhere: a short stub in the right direction.
        const down = Math.sign(y2 - y1);
        x2 = x1 + laneHeight * 0.3;
        y2 = y1 + down * laneHeight * 0.42;
      }
      if (!visible(x1, x2)) continue;
      const lit = isLit(message.send) && (event === null || outcome === "dropped" || isLit(event));
      const { faults } = events[message.send] as { faults: readonly string[] };
      const lost = outcome === "dropped" && reason !== "not-listening";
      const trouble = lost || faults.length > 0;
      const key = `${message.from}>${message.to}/${Math.round(x1 / LINE_GRID)}/${Math.round(
        x2 / LINE_GRID,
      )}/${outcome}${trouble}${lit}`;
      const same = merged.get(key);
      if (same !== undefined) {
        same.count++;
        continue;
      }
      const line = { message: position, x1, y1, x2, y2, outcome, trouble, lit, count: 1 };
      const labelled = { ...line, label: null };
      merged.set(key, labelled);
      lines.push(labelled);
    }
  };
  index.messages.forEach(add);
  return lines;
}

/** Names as many lines as fit without the names touching each other. */
function labelLines(index: TraceIndex, lines: Line[]): void {
  const taken: { x: number; y: number; w: number; label: string }[] = [];
  const order = [...lines].sort((a, b) => Number(b.trouble) - Number(a.trouble));
  for (const line of order) {
    const { tag } = index.messages[line.message]!;
    const label = tag.length > 14 ? `${tag.slice(0, 13)}…` : tag;
    const w = label.length * LABEL_WIDTH + 8;
    const [dx, dy] = [line.x2 - line.x1, Math.abs(line.y2 - line.y1)];
    if (Math.hypot(dx, dy) < w + 14) continue;
    // Steep lines stand close together. A name across them would hide more than it tells.
    if (dx < 20 && !line.trouble) continue;
    const { x, y } = labelSpot(line);
    const blocked = taken.some((t) => {
      const apart = Math.abs(t.x - x);
      // The same name again nearby says nothing new.
      if (t.label === label && t.y === y && apart < 110) return true;
      return apart < (t.w + w) / 2 && Math.abs(t.y - y) < 13;
    });
    if (blocked) continue;
    taken.push({ x, y, w, label });
    line.label = label;
  }
}

/** Nearer to the sender, where fewer lines cross. */
export function labelSpot(line: Line): { x: number; y: number } {
  return { x: line.x1 + (line.x2 - line.x1) * 0.42, y: line.y1 + (line.y2 - line.y1) * 0.42 };
}

function makeOperations(
  index: TraceIndex,
  xOf: (event: number) => number,
  isLit: (event: number) => boolean,
  yOf: (lane: string) => number,
  width: number,
  visible: (x1: number, x2: number) => boolean,
): OperationBar[] {
  const bars: OperationBar[] = [];
  const levels = new Map<string, number[]>();
  for (const [operation, op] of index.operations.entries()) {
    const x1 = xOf(op.invoke);
    // Without an answer it may take effect at any later time, so it has no end.
    const known = op.status === "ok" && op.end !== null;
    const x2 = known ? xOf(op.end!) : width;
    const ends = levels.get(op.client) ?? [];
    levels.set(op.client, ends);
    let level = ends.findIndex((end) => end < x1);
    if (level === -1) level = ends.length;
    ends[level] = op.end === null ? Number.POSITIVE_INFINITY : xOf(op.end);
    if (!visible(x1, x2)) continue;
    bars.push({
      operation,
      x1,
      x2,
      y: yOf(op.client),
      level: Math.min(level, 2),
      status: op.status,
      lit: isLit(op.invoke),
      label: op.op,
    });
  }
  return bars;
}

function makeTicks(
  index: TraceIndex,
  scale: Scale,
  view: View,
  px: (x: number) => number,
  width: number,
  first: number,
  last: number,
): Scene["ticks"] {
  const ticks: Scene["ticks"] = [];
  if (scale.mode === "true") {
    const step = niceStep((view.span / width) * 90);
    for (let t = Math.ceil(view.from / step) * step; ; t += step) {
      const x = px(scale.ofTime(t));
      if (x > width || t > view.from + view.span) return ticks;
      if (x >= 0) ticks.push({ x, label: formatTime(t) });
    }
  }
  const { events } = index.trace;
  let free = 0;
  let before = -1;
  for (let id = first; id <= last; id++) {
    const { t } = events[id]!;
    if (t === before) continue;
    before = t;
    const x = px(scale.ofEvent(id));
    if (x < free || x < 0 || x > width) continue;
    const label = formatTime(t);
    ticks.push({ x, label });
    free = x + Math.max(64, label.length * 7 + 14);
  }
  return ticks;
}

/** 1, 2 or 5 times a power of ten. */
function niceStep(rough: number): number {
  const power = 10 ** Math.floor(Math.log10(rough));
  const share = rough / power;
  return power * (share <= 1 ? 1 : share <= 2 ? 2 : share <= 5 ? 5 : 10);
}

/** What is under a point: an event, or a message by its line. */
export function hitTest(
  scene: Scene,
  index: TraceIndex,
  x: number,
  y: number,
  reach = 10,
): number | null {
  let best: number | null = null;
  let distance = reach;
  for (const glyph of scene.glyphs) {
    const d = Math.hypot(glyph.x - x, glyph.y - y) - (glyph.trouble ? 3 : 0);
    if (d < distance) [best, distance] = [glyph.event, d];
  }
  if (best !== null) return best;
  for (const line of scene.lines) {
    const d = distanceToLine(line, x, y);
    if (d < Math.min(distance, 7)) [best, distance] = [index.messages[line.message]!.send, d];
  }
  return best;
}

function distanceToLine({ x1, y1, x2, y2 }: Line, x: number, y: number): number {
  const [dx, dy] = [x2 - x1, y2 - y1];
  const length = dx * dx + dy * dy;
  const share = length === 0 ? 0 : ((x - x1) * dx + (y - y1) * dy) / length;
  const at = Math.max(0, Math.min(1, share));
  return Math.hypot(x1 + at * dx - x, y1 + at * dy - y);
}
