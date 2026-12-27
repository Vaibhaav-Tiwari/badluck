import { AXIS, type Glyph, type Line, labelSpot, type Scene } from "../model/scene.ts";
import type { Palette } from "./palette.ts";

type Ctx = CanvasRenderingContext2D;

/** Everything outside the causal past, when only that is shown. */
const DIM = 0.13;
/** Everything after the cursor: it has not happened yet. */
const FUTURE = 0.7;

/** Makes a canvas match its size on screen and returns a context measured in CSS pixels. */
export function prepare(canvas: HTMLCanvasElement, width: number, height: number): Ctx | null {
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx?.clearRect(0, 0, width, height);
  return ctx;
}

export function paintScene(ctx: Ctx, scene: Scene, palette: Palette): void {
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  paintRuling(ctx, scene, palette);
  paintTears(ctx, scene, palette);
  if (!scene.dense) paintLanes(ctx, scene, palette);
  paintOperations(ctx, scene, palette);
  // What is dimmed goes below what is not.
  for (const lit of [false, true]) {
    for (const line of scene.lines) {
      if (line.lit === lit) paintLine(ctx, line, palette, scene.dense);
    }
  }
  // A dense bundle of lines would hide the lanes they run between.
  if (scene.dense) paintLanes(ctx, scene, palette);
  for (const line of scene.lines) if (line.label !== null) paintLabel(ctx, line, palette);
  for (const lit of [false, true]) {
    for (const glyph of scene.glyphs) if (glyph.lit === lit) paintGlyph(ctx, glyph, palette);
  }
  ctx.globalAlpha = 1;
  paintViolation(ctx, scene, palette);
}

/** Drawn on a layer of its own, because it moves with every step while the rest stands still. */
export function paintCursor(
  ctx: Ctx,
  scene: Scene,
  event: number,
  y: number | null,
  label: string,
  palette: Palette,
  veil: boolean,
): void {
  const x = scene.xOf(event);
  const from = Math.max(0, Math.min(scene.width, x + 0.5));
  if (veil) {
    ctx.globalAlpha = FUTURE;
    ctx.fillStyle = palette.paper;
    ctx.fillRect(from, AXIS - 4, scene.width - from, scene.height - AXIS + 4);
  }
  ctx.globalAlpha = 1;
  if (x < -1 || x > scene.width + 1) return;

  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 1;
  segment(ctx, x, AXIS - 6, x, scene.height);
  if (y !== null) {
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.font = `600 12px ${palette.font}`;
  const width = ctx.measureText(label).width + 14;
  const left = Math.max(0, Math.min(scene.width - width, x - width / 2));
  // A time that would stick out from under the flag is worse than none.
  ctx.fillStyle = palette.paper;
  ctx.fillRect(left - 4, 2, width + 8, 20);
  for (const tick of scene.ticks) {
    if (tick.x + 4 > left + width || tick.x + 72 < left) continue;
    ctx.fillRect(tick.x + 2, 2, 70, 20);
  }
  ctx.fillStyle = palette.ink;
  ctx.fillRect(left, 2, width, 20);
  ctx.beginPath();
  ctx.moveTo(x - 4, 21.5);
  ctx.lineTo(x + 4, 21.5);
  ctx.lineTo(x, 26);
  ctx.fill();
  ctx.fillStyle = palette.paper;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, left + width / 2, 12.5);
}

/** Where two runs part: a mark on both, at the same place. */
export function paintSplit(ctx: Ctx, scene: Scene, event: number, palette: Palette): void {
  const x = scene.xOf(event) - 3;
  if (x < -20 || x > scene.width + 20) return;
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([6, 3, 1, 3]);
  segment(ctx, x, AXIS - 2, x, scene.height);
  ctx.setLineDash([]);
}

function segment(ctx: Ctx, x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function paintRuling(ctx: Ctx, scene: Scene, palette: Palette): void {
  ctx.strokeStyle = palette.rule;
  ctx.fillStyle = palette.soft;
  ctx.font = `12px ${palette.font}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 1;
  for (const { x, label } of scene.ticks) {
    const at = Math.round(x) + 0.5;
    segment(ctx, at, AXIS - 8, at, scene.height);
    if (x + ctx.measureText(label).width < scene.width) ctx.fillText(label, x + 4, 12.5);
  }
  segment(ctx, 0, AXIS - 0.5, scene.width, AXIS - 0.5);
  if (scene.heal !== null) {
    ctx.strokeStyle = palette.soft;
    segment(ctx, scene.heal - 1.5, AXIS, scene.heal - 1.5, scene.height);
    segment(ctx, scene.heal + 1.5, AXIS, scene.heal + 1.5, scene.height);
  }
}

function paintLanes(ctx: Ctx, scene: Scene, palette: Palette): void {
  for (const lane of scene.lanes) {
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = lane.kind === "node" ? 1.5 : 0.75;
    if (lane.kind === "client") ctx.setLineDash([1, 4]);
    segment(ctx, 0, lane.y, scene.width, lane.y);
    ctx.setLineDash([]);
  }
  for (const { kind, y, x1, x2 } of scene.spans) {
    const [left, right] = [Math.max(-20, x1), Math.min(scene.width + 20, x2)];
    const h = 8;
    // The lane itself is interrupted, then filled in the way an engraver would.
    ctx.fillStyle = palette.paper;
    ctx.fillRect(left, y - h, right - left, 2 * h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, y - h, right - left, 2 * h);
    ctx.clip();
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    if (kind === "down") {
      for (let x = Math.floor(left / 5) * 5 - 2 * h; x < right; x += 5) {
        ctx.moveTo(x, y + h);
        ctx.lineTo(x + 2 * h, y - h);
      }
    } else {
      for (let x = Math.ceil(left / 5) * 5; x < right; x += 5) {
        ctx.moveTo(x, y - 4);
        ctx.lineTo(x, y + 4);
      }
    }
    ctx.stroke();
    ctx.restore();
  }
}

/** The network is torn: ragged edges in time, and a cut between the lanes that lost each other. */
function paintTears(ctx: Ctx, scene: Scene, palette: Palette): void {
  ctx.strokeStyle = palette.alarm;
  ctx.lineWidth = 1.25;
  for (const { x1, x2, between, oneWay } of scene.tears) {
    const [left, right] = [Math.max(-8, x1), Math.min(scene.width + 8, x2)];
    if (oneWay) ctx.setLineDash([7, 4]);
    for (const y of between) {
      ctx.beginPath();
      let up = true;
      ctx.moveTo(left, y);
      for (let x = left + 5; x < right; x += 5) {
        ctx.lineTo(x, y + (up ? -3 : 3));
        up = !up;
      }
      ctx.lineTo(right, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const [first, last] = [between[0], between.at(-1)];
    if (first === undefined || last === undefined) continue;
    for (const x of [x1, x2]) {
      if (x < 0 || x >= scene.width) continue;
      segment(ctx, x, first - 9, x, last + 9);
    }
  }
}

function paintOperations(ctx: Ctx, scene: Scene, palette: Palette): void {
  ctx.font = `600 11px ${palette.font}`;
  ctx.textBaseline = "bottom";
  for (const { x1, x2, y, level, status, lit, label } of scene.operations) {
    const top = y - 9 - level * 5;
    if (scene.dense) {
      ctx.globalAlpha = lit ? 0.3 : DIM;
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = 1;
      segment(ctx, Math.max(-8, x1), top, Math.min(scene.width + 8, x2), top);
      continue;
    }
    const [left, right] = [Math.max(-8, x1), Math.min(scene.width + 8, x2)];
    ctx.globalAlpha = lit ? 1 : DIM * 2;
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1;
    if (status === "unknown") ctx.setLineDash([4, 3]);
    segment(ctx, left, top, right, top);
    ctx.setLineDash([]);
    segment(ctx, x1, top - 3, x1, y);
    if (status === "ok") segment(ctx, x2, top - 3, x2, y);
    if (level === 0 && right - left > ctx.measureText(label).width + 10) {
      ctx.fillStyle = palette.soft;
      ctx.textAlign = "left";
      ctx.fillText(label, Math.max(2, x1 + 4), top - 1);
    }
  }
  ctx.globalAlpha = 1;
}

function paintLine(ctx: Ctx, line: Line, palette: Palette, dense: boolean): void {
  const { x1, y1, x2, y2, outcome, trouble, lit, count } = line;
  ctx.globalAlpha = lit ? 1 : DIM;
  const colour = trouble ? palette.alarm : palette.ink;
  ctx.strokeStyle = colour;
  ctx.lineWidth = trouble ? 1.4 : count > 1 ? 1.25 : 0.9;
  if (outcome === "dropped") ctx.setLineDash([5, 3]);
  else if (outcome === "in-flight") ctx.setLineDash([2, 3]);
  if (dense) {
    ctx.setLineDash([]);
    ctx.lineWidth = trouble ? 0.8 : 0.6;
    ctx.globalAlpha *= trouble ? 0.55 : 0.2;
  }
  segment(ctx, x1, y1, x2, y2);
  ctx.setLineDash([]);
  if (dense) return;
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (length < 1) return;
  if (outcome === "delivered" && length > 14) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const tip = { x: x2 - 3 * Math.cos(angle), y: y2 - 3 * Math.sin(angle) };
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    for (const side of [0.32, -0.32]) {
      ctx.lineTo(tip.x - 8 * Math.cos(angle + side), tip.y - 8 * Math.sin(angle + side));
    }
    ctx.fill();
  } else if (outcome === "dropped") {
    cross(ctx, x2, y2, 4, trouble ? 1.75 : 1);
  }
}

function paintLabel(ctx: Ctx, line: Line, palette: Palette): void {
  if (!line.lit) return;
  const { x, y } = labelSpot(line);
  const angle = Math.atan2(line.y2 - line.y1, line.x2 - line.x1);
  ctx.globalAlpha = 1;
  ctx.save();
  ctx.translate(x, y);
  // Along the line like a name on a map, unless that makes it hard to read.
  if (Math.abs(angle) < 1) ctx.rotate(angle);
  ctx.font = `500 12px ${palette.font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 5;
  ctx.strokeStyle = palette.paper;
  ctx.strokeText(line.label!, 0, 0);
  ctx.fillStyle = line.trouble ? palette.alarm : palette.ink;
  ctx.fillText(line.label!, 0, 0);
  ctx.restore();
}

function cross(ctx: Ctx, x: number, y: number, r: number, width: number): void {
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x - r, y - r);
  ctx.lineTo(x + r, y + r);
  ctx.moveTo(x + r, y - r);
  ctx.lineTo(x - r, y + r);
  ctx.stroke();
}

function dot(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, 2 * Math.PI);
}

export function paintGlyph(ctx: Ctx, glyph: Glyph, palette: Palette): void {
  const { shape, x, y, count, trouble, lit } = glyph;
  ctx.globalAlpha = lit ? 1 : DIM;
  const colour = trouble ? palette.alarm : palette.ink;
  ctx.strokeStyle = colour;
  ctx.fillStyle = colour;
  ctx.lineWidth = 1.25;
  if (count > 1 && !trouble) {
    // Too many to tell apart: the taller, the more.
    const h = Math.min(13, 4 + 2.2 * Math.log2(count));
    ctx.lineWidth = 1.5;
    segment(ctx, x, y - h, x, y + h);
    return;
  }
  switch (shape) {
    case "start":
      ctx.lineWidth = 2;
      segment(ctx, x, y - 8, x, y + 8);
      break;
    case "crash":
      cross(ctx, x, y, 7, 3);
      break;
    case "exception":
      ctx.beginPath();
      ctx.moveTo(x, y - 8);
      ctx.lineTo(x + 8, y);
      ctx.lineTo(x, y + 8);
      ctx.lineTo(x - 8, y);
      ctx.fill();
      break;
    case "pause":
      ctx.lineWidth = 2.5;
      segment(ctx, x - 2.5, y - 8, x - 2.5, y + 8);
      segment(ctx, x + 2.5, y - 8, x + 2.5, y + 8);
      break;
    case "resume":
      ctx.lineWidth = 2;
      segment(ctx, x, y - 8, x, y + 8);
      break;
    case "clock":
      dot(ctx, x, y, 7);
      ctx.fillStyle = palette.paper;
      ctx.fill();
      ctx.stroke();
      segment(ctx, x, y, x, y - 5);
      segment(ctx, x, y, x + 3.5, y + 1.5);
      break;
    case "observe":
      ctx.beginPath();
      ctx.moveTo(x, y - 4.5);
      ctx.lineTo(x + 4.5, y);
      ctx.lineTo(x, y + 4.5);
      ctx.lineTo(x - 4.5, y);
      ctx.fill();
      break;
    case "disk":
    case "sync":
      ctx.fillStyle = shape === "sync" ? palette.ink : palette.paper;
      ctx.fillRect(x - 3, y - 3, 6, 6);
      ctx.strokeRect(x - 3, y - 3, 6, 6);
      break;
    case "lost":
      cross(ctx, x, y, 3.5, trouble ? 1.75 : 1);
      break;
    case "give-up":
      dot(ctx, x, y, 3.5);
      ctx.fillStyle = palette.paper;
      ctx.fill();
      ctx.stroke();
      break;
    case "invoke":
    case "respond":
    case "deliver":
      dot(ctx, x, y, 2.75);
      ctx.fill();
      break;
    case "send":
      dot(ctx, x, y, 2);
      ctx.fill();
      break;
    case "tick":
      segment(ctx, x, y - 4, x, y + 4);
      break;
  }
}

function paintViolation(ctx: Ctx, scene: Scene, palette: Palette): void {
  if (scene.violation === null) return;
  const { x, y } = scene.violation;
  if (x < -10 || x > scene.width + 10) return;
  ctx.strokeStyle = palette.alarm;
  ctx.lineWidth = 2;
  segment(ctx, x + 5, AXIS, x + 5, scene.height);
  ctx.lineWidth = 0.75;
  segment(ctx, x + 8.5, AXIS, x + 8.5, scene.height);
  if (y === null) return;
  ctx.lineWidth = 1.5;
  dot(ctx, x, y, 12);
  ctx.stroke();
}

/** The whole run at a glance, a few pixels per lane. */
/** The whole run without words. `bold` if it is a picture rather than a map to scroll by. */
export function paintOverview(ctx: Ctx, scene: Scene, palette: Palette, bold = false): void {
  ctx.strokeStyle = bold ? palette.soft : palette.rule;
  ctx.lineWidth = 1;
  for (const { y } of scene.lanes) segment(ctx, 0, y - AXIS, scene.width, y - AXIS);
  ctx.strokeStyle = bold ? palette.ink : palette.soft;
  for (const { x1, x2, y1, y2, trouble } of scene.lines) {
    if (trouble) continue;
    ctx.globalAlpha = bold ? 0.75 : 0.35;
    ctx.lineWidth = bold ? 1 : 0.5;
    segment(ctx, x1, y1 - AXIS, x2, y2 - AXIS);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = palette.ink;
  for (const { x1, x2, y, kind } of scene.spans) {
    ctx.globalAlpha = kind === "down" ? 0.7 : 0.35;
    ctx.fillRect(x1, y - AXIS - 2, Math.max(1.5, x2 - x1), 4);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = palette.alarm;
  ctx.strokeStyle = palette.alarm;
  for (const { x1, x2, between } of scene.tears) {
    for (const y of between) segment(ctx, x1, y - AXIS, Math.min(scene.width, x2), y - AXIS);
  }
  for (const { trouble, x, y } of scene.glyphs) {
    if (trouble) ctx.fillRect(x - 1.5, y - AXIS - 3, 3, 6);
  }
  if (scene.violation !== null) ctx.fillRect(scene.violation.x, 0, 2.5, scene.height);
}
