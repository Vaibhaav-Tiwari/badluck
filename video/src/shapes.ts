import { bad, cream, ink, mix } from "./palette.ts";

const darkBad = mix(bad, ink, 0.26);

export type Ctx = CanvasRenderingContext2D;

export function blob(ctx: Ctx, points: readonly (readonly [number, number])[]) {
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
}

/** Cut out of paper: a cream edge, so that every picture reads on every ground. */
function sticker(ctx: Ctx, color: string, edge: number, path: (ctx: Ctx) => void) {
  if (edge > 0) {
    ctx.lineJoin = "round";
    ctx.lineWidth = edge * 2;
    ctx.strokeStyle = cream;
    path(ctx);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  path(ctx);
  ctx.fill();
}

const pictures: Record<string, (ctx: Ctx) => void> = {
  /** The sun. */
  item4(ctx) {
    ctx.beginPath();
    const rays = 11;
    for (let i = 0; i < rays * 2; i++) {
      const angle = (i / (rays * 2)) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 === 0 ? 1 : 0.68;
      ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
    }
    ctx.closePath();
  },
  /** The boat. */
  item2(ctx) {
    ctx.beginPath();
    ctx.moveTo(-1, 0.32);
    ctx.lineTo(1, 0.32);
    ctx.quadraticCurveTo(0.78, 0.92, 0.3, 0.92);
    ctx.lineTo(-0.42, 0.92);
    ctx.quadraticCurveTo(-0.86, 0.84, -1, 0.32);
    ctx.closePath();
    ctx.moveTo(-0.04, 0.18);
    ctx.lineTo(-0.04, -1);
    ctx.quadraticCurveTo(-0.16, -0.3, -0.74, 0.18);
    ctx.closePath();
    ctx.moveTo(0.12, 0.18);
    ctx.lineTo(0.12, -0.74);
    ctx.quadraticCurveTo(0.7, -0.36, 0.78, 0.18);
    ctx.closePath();
  },
  /** The bird. */
  item1(ctx) {
    ctx.beginPath();
    ctx.moveTo(1.02, -0.32);
    ctx.lineTo(0.72, -0.5);
    ctx.quadraticCurveTo(0.5, -0.78, 0.2, -0.56);
    ctx.quadraticCurveTo(-0.02, -0.36, -0.22, -0.1);
    ctx.quadraticCurveTo(-0.3, -0.62, -0.72, -0.94);
    ctx.quadraticCurveTo(-0.86, -0.36, -0.64, 0.08);
    ctx.lineTo(-1.06, 0.42);
    ctx.quadraticCurveTo(-0.42, 0.76, 0.12, 0.56);
    ctx.quadraticCurveTo(0.72, 0.32, 0.76, -0.2);
    ctx.closePath();
  },
  /** The tree. */
  item5(ctx) {
    ctx.beginPath();
    ctx.moveTo(-0.1, 1);
    ctx.lineTo(-0.1, 0.42);
    ctx.lineTo(-0.72, 0.42);
    ctx.lineTo(-0.36, -0.08);
    ctx.lineTo(-0.58, -0.08);
    ctx.lineTo(0, -1);
    ctx.lineTo(0.58, -0.08);
    ctx.lineTo(0.36, -0.08);
    ctx.lineTo(0.72, 0.42);
    ctx.lineTo(0.1, 0.42);
    ctx.lineTo(0.1, 1);
    ctx.closePath();
  },
  /** The fish. */
  item3(ctx) {
    ctx.beginPath();
    ctx.moveTo(-1, 0);
    ctx.quadraticCurveTo(-0.3, -0.78, 0.5, -0.06);
    ctx.lineTo(1, -0.5);
    ctx.quadraticCurveTo(0.82, 0, 1, 0.5);
    ctx.lineTo(0.5, 0.06);
    ctx.quadraticCurveTo(-0.3, 0.78, -1, 0);
    ctx.closePath();
  },
};

const eyes: Record<string, readonly [number, number, number]> = {
  item1: [0.46, -0.44, 0.085],
  item3: [-0.56, -0.1, 0.09],
};

export function picture(ctx: Ctx, item: string, size: number, color: string, edge = 9) {
  const path = pictures[item];
  if (path === undefined) throw new Error(`no picture for ${item}`);
  ctx.save();
  ctx.scale(size, size);
  sticker(ctx, color, edge / size, path);
  const eye = eyes[item];
  if (eye !== undefined) {
    ctx.beginPath();
    ctx.arc(...eye, 0, Math.PI * 2);
    ctx.fillStyle = cream;
    ctx.fill();
  }
  ctx.restore();
}

/** `left` is the time the key has left, from 1 to 0. At 0 only its outline remains. */
export function key(ctx: Ctx, left: number, size = 1) {
  ctx.save();
  ctx.scale(size, size);
  const dead = left <= 0;
  ctx.lineWidth = 7;
  ctx.lineJoin = "round";
  ctx.strokeStyle = ink;
  ctx.fillStyle = cream;
  if (dead) ctx.setLineDash([9, 8]);
  blob(ctx, [
    [-9, 26],
    [9, 26],
    [9, 58],
    [28, 58],
    [28, 73],
    [9, 73],
    [9, 84],
    [28, 84],
    [28, 99],
    [-9, 99],
  ]);
  if (!dead) ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 37, 0, Math.PI * 2);
  if (!dead) ctx.fill();
  ctx.stroke();
  if (!dead) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 25, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left);
    ctx.closePath();
    ctx.fillStyle = ink;
    ctx.fill();
  }
  ctx.restore();
}

/** "May I have the key?" */
export function keyhole(ctx: Ctx, size = 1) {
  ctx.save();
  ctx.scale(size, size);
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(0, -8, 15, 0, Math.PI * 2);
  ctx.fill();
  blob(ctx, [
    [-6, 0],
    [6, 0],
    [13, 26],
    [-13, 26],
  ]);
  ctx.fill();
  ctx.restore();
}

export function tick(ctx: Ctx, size = 1, color = ink) {
  ctx.save();
  ctx.scale(size, size);
  ctx.lineWidth = 9;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.moveTo(-17, 1);
  ctx.lineTo(-5, 13);
  ctx.lineTo(18, -13);
  ctx.stroke();
  ctx.restore();
}

/** What a client gets back. */
export function ticket(ctx: Ctx, size = 1) {
  ctx.save();
  ctx.scale(size, size);
  ctx.beginPath();
  ctx.roundRect(-94, -36, 188, 72, 8);
  ctx.fillStyle = cream;
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = ink;
  ctx.stroke();
  ctx.fillStyle = ink;
  ctx.font = "800 40px Besley";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("saved", -76, 12);
  ctx.translate(65, 0);
  tick(ctx, 0.78);
  ctx.restore();
}

/**
 * Misfortune: a nightcap, long, limp and striped. Its origin is the middle of the brim; `droop`
 * swings the end.
 */
export function nightcap(ctx: Ctx, size = 1, droop = 0) {
  ctx.save();
  ctx.scale(size, size);
  const end: [number, number] = [142 + droop * 26, 22 + droop * 74];
  // The outer edge from the back of the head to the end, and the inner one back to the front.
  const outer = [[-78, 4], [-74, -158], [104 + droop * 20, -186], end] as const;
  const inner = [[78, 4], [62, -52], [84 + droop * 14, -70], end] as const;
  const at = (curve: typeof outer | typeof inner, t: number): [number, number] => {
    const [a, b, c, d] = curve;
    const u = 1 - t;
    const mix = (i: 0 | 1) =>
      u ** 3 * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t ** 3 * d[i];
    return [mix(0), mix(1)];
  };
  const stripes = 7;
  const steps = 5;
  for (let i = 0; i < stripes; i++) {
    ctx.beginPath();
    for (let k = 0; k <= steps; k++) ctx.lineTo(...at(outer, (i + k / steps) / stripes));
    for (let k = steps; k >= 0; k--) ctx.lineTo(...at(inner, (i + k / steps) / stripes));
    ctx.closePath();
    ctx.fillStyle = i % 2 === 0 ? bad : darkBad;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 1;
    ctx.fill();
    ctx.stroke();
  }
  ctx.fillStyle = bad;
  ctx.beginPath();
  ctx.roundRect(-86, -8, 172, 22, 11);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(end[0], end[1] + 8, 17, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Smaller bad luck: something that took a little longer than usual. */
export function delay(ctx: Ctx, size = 1) {
  ctx.save();
  ctx.scale(size, size);
  ctx.fillStyle = bad;
  // An hourglass, so that the shape says it too.
  blob(ctx, [
    [-24, -30],
    [24, -30],
    [5, 0],
    [24, 30],
    [-24, 30],
    [-5, 0],
  ]);
  ctx.fill();
  ctx.restore();
}
