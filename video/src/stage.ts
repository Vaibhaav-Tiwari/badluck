import {
  between,
  chance,
  clamp,
  inOut,
  lerp,
  outBack,
  outCubic,
  ring,
  smooth,
  sway,
  windUp,
} from "./ease.ts";
import { bad, cream, ink, mix, people, shade } from "./palette.ts";
import { type Ctx, key, keyhole, nightcap, picture, tick, ticket } from "./shapes.ts";
import type { Flight, Freeze, Lease, Take } from "./take.ts";

/** The stage is 1920 by 1080, with its floor at `FLOOR`. Cameras move over it. */
export const FLOOR = 820;
export const PAGE = { x: 960, y: 566, w: 336, h: 392 };
const HAND = 0.4;
/** Pictures for later stand behind the first one. */
const QUEUE = 84;
/** How long a client shows what it is about to give away. */
const SHOW = 1.3;

interface Place {
  x: number;
  /** Top of the head, over the floor. */
  height: number;
  /** Which way the page is. */
  side: 1 | -1;
}

export const places: Record<string, Place> = {
  alice: { x: 172, height: 214, side: 1 },
  worker2: { x: 540, height: 226, side: 1 },
  storage: { x: PAGE.x, height: 460, side: 1 },
  lock: { x: PAGE.x, height: 660, side: 1 },
  worker1: { x: 1380, height: 292, side: -1 },
  bob: { x: 1748, height: 214, side: -1 },
};

/** Where on the page each picture goes, and how big it is. */
const spots: Record<string, readonly [number, number, number]> = {
  item4: [0.75, 0.19, 58],
  item1: [0.31, 0.24, 62],
  item2: [0.35, 0.58, 64],
  item5: [0.79, 0.56, 62],
  item3: [0.57, 0.85, 50],
};

type Point = [x: number, y: number];

const place = (node: string) => {
  const found = places[node];
  if (found === undefined) throw new Error(`no place for ${node}`);
  return found;
};

const isClient = (node: string) => node in people;

/** Where a client holds things up. */
const overhead = (node: string): Point => [place(node).x, FLOOR - place(node).height - 74];
const hook: Point = [PAGE.x, 164];
const keyHand = (worker: string): Point => {
  const { x, side, height } = place(worker);
  return [x - side * 132, FLOOR - height - 34];
};
const sheetHand = (worker: string): Point => [
  place(worker).x + place(worker).side * (worker === "worker1" ? 142 : 172),
  704,
];
const chest = (worker: string): Point => [place(worker).x, FLOOR - 62];

function ends(flight: Flight): [Point, Point] {
  const { tag, from, to } = flight;
  switch (tag) {
    case "add":
      return [
        overhead(from),
        [chest(to)[0] - place(to).side * QUEUE * flight.behind, chest(to)[1]],
      ];
    case "acquire":
      return [
        [place(from).x, FLOOR - place(from).height],
        [hook[0], hook[1] + 60],
      ];
    case "granted":
      return [hook, keyHand(to)];
    case "release":
      return [keyHand(from), hook];
    case "read":
      return [sheetHand(from), [PAGE.x, PAGE.y]];
    case "contents":
      return [[PAGE.x, PAGE.y], sheetHand(to)];
    case "write":
      return [sheetHand(from), [PAGE.x, PAGE.y]];
    case "saved":
      return [[PAGE.x, PAGE.y], chest(to)];
    case "result":
      return [chest(from), overhead(to)];
    default:
      throw new Error(`the stage cannot show "${tag}"`);
  }
}

/** Draws back, and then comes down faster and faster. */
const slam = (p: number) => p ** 3.2 - Math.sin(Math.min(1, p / 0.45) * Math.PI) * 0.045;
/** Comes close, hangs there while everybody can still see what is underneath, and falls. */
const loom = (p: number) =>
  smooth(clamp(p / 0.42)) * 0.42 +
  clamp((p - 0.42) / 0.4) * 0.03 +
  clamp((p - 0.82) / 0.18) ** 2 * 0.55;
const down = (flight: Flight, p: number) => (flight.fatal ? loom(p) : slam(p));

/** Nothing hangs in the air for longer than this; it is held back at the sender instead. */
const LONGEST = 0.95;
/** The one that destroys something is seen coming. */
const DREAD = 2.1;
const launch = ({ start, land, hangs, fatal }: Flight) =>
  hangs ? start : Math.max(start, land - (fatal ? DREAD : LONGEST));
/** How far it has got. What is in the air when somebody freezes hangs there for that moment. */
const course = (flight: Flight, f: number, { clock }: Take) =>
  flight.hangs
    ? between(clock.sim(f), clock.sim(flight.start), clock.sim(flight.land))
    : between(f, launch(flight), flight.land);

function whereIs(flight: Flight, f: number, take: Take): { at: Point; p: number } {
  const p = course(flight, f, take);
  const [a, b] = ends(flight);
  const isPaper = flight.tag === "contents" || flight.tag === "write";
  // A copy is taken gently. A new version is slammed down.
  const x = flight.tag === "write" ? down(flight, p) : isPaper ? inOut(p) : p;
  const distance = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const lift = flight.tag === "add" || flight.tag === "result" ? 0.42 : isPaper ? 0.16 : 0.24;
  const arc = distance * lift * 4 * x * (1 - x);
  return { at: [lerp(a[0], b[0], x), lerp(a[1], b[1], x) - arc], p };
}

const isPast = (flight: Flight, f: number) => f >= Math.max(flight.taken, flight.land);

/** The colour of the room, and the one that is taking its place from `burst.at` outwards. */
export interface Ground {
  paper: string;
  burst?: { paper: string; at: Point; share: number };
}

export function room(ctx: Ctx, { paper, burst }: Ground) {
  const paint = (color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(-4000, -4000, 12_000, 4000 + FLOOR);
    ctx.fillStyle = mix(color, cream, 0.3);
    ctx.beginPath();
    ctx.arc(PAGE.x, 560, 452, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = shade(color);
    ctx.fillRect(-4000, FLOOR, 12_000, 4000);
  };
  paint(paper);
  if (burst === undefined || burst.share <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(...burst.at, burst.share * 2700, 0, Math.PI * 2);
  ctx.clip();
  paint(burst.paper);
  ctx.restore();
}

/** What the actors do besides acting out the trace. */
interface Direction {
  /** Everybody looks here, and not at what goes on. */
  gaze?: Point;
  /** Shows who is who from the first second to the second. */
  names?: [from: number, to: number];
  /** Everybody jumps for joy, one after another, from this second on. */
  cheer?: number;
  /** For how long, in seconds, what a write took away hangs there before it falls. */
  hang?: number;
}

/** Draws a take at any moment. It has no memory of the frame before. */
export class Stage {
  readonly take: Take;
  readonly #direction: Direction;
  constructor(take: Take, direction: Direction = {}) {
    this.take = take;
    this.#direction = direction;
  }

  draw(ctx: Ctx, f: number, ground: Ground) {
    room(ctx, ground);
    this.#lock(ctx, f);
    // Out from behind the paper that hit it. Once clear of the paper, it is in front of everybody.
    const isBehind = this.take.pages.some(
      ({ at }) => this.#direction.hang !== undefined && f >= at && f < at + 0.3,
    );
    if (isBehind) this.#falling(ctx, f);
    this.#page(ctx, f);
    for (const node of ["alice", "bob", "worker1", "worker2"]) this.actor(ctx, node, f);
    for (const node of ["worker1", "worker2"]) this.#belongings(ctx, node, f);
    for (const lease of this.take.leases) this.#key(ctx, lease, f);
    for (const flight of this.take.flights) this.#flight(ctx, flight, f);
    if (!isBehind) this.#falling(ctx, f);
    this.#names(ctx, f);
  }

  /** One client alone, with what it is told. */
  client(ctx: Ctx, node: string, f: number) {
    this.actor(ctx, node, f);
    for (const flight of this.take.flights) {
      if (flight.tag === "result" && flight.to === node) this.#flight(ctx, flight, f);
    }
  }

  #lock(ctx: Ctx, f: number) {
    const { leases, flights } = this.take;
    const freeze = this.#frozen("lock", f);
    const asked = flights.filter(({ tag }) => tag === "acquire" || tag === "release");
    const shake = asked.reduce((sum, { land }) => sum + sway(f - land, 17, 4.5), 0);
    ctx.save();
    ctx.translate(PAGE.x, 0);
    ctx.rotate(shake * 0.05);
    ctx.fillStyle = ink;
    ctx.fillRect(-4, -600, 8, 706);
    ctx.beginPath();
    ctx.roundRect(-58, 92, 116, 30, 15);
    ctx.fill();
    ctx.fillRect(-4, 118, 8, 22);
    const isOut = leases.some(
      (lease) => f >= launch(this.#grantOf(lease)) && f < this.#isBack(lease),
    );
    if (!isOut) {
      ctx.translate(hook[0] - PAGE.x, hook[1]);
      ctx.rotate(shake * 0.16);
      key(ctx, 1);
      ctx.translate(-hook[0] + PAGE.x, -hook[1]);
    }
    if (freeze !== null) {
      ctx.translate(0, 90);
      cap(ctx, freeze, f, 0.72);
    }
    ctx.restore();
  }

  #grantOf({ n }: Lease): Flight {
    return this.take.flights.find(({ tag, lease }) => tag === "granted" && lease === n)!;
  }

  /** When the lock has a key to give again: it came back, or its time was up. */
  #isBack(lease: Lease): number {
    const back = this.take.flights.find((x) => x.tag === "release" && x.lease === lease.n);
    return Math.min(back?.land ?? Number.POSITIVE_INFINITY, lease.ends);
  }

  #key(ctx: Ctx, lease: Lease, f: number) {
    const grant = this.#grantOf(lease);
    if (f < launch(grant) || f >= lease.returned) return;
    const { at, p } = whereIs(grant, f, this.take);
    const holder = lease.holder;
    const left = clamp((lease.ends - f) / (lease.ends - lease.start));
    const freeze = this.#frozen(holder, f);
    const { side } = place(holder);
    ctx.save();
    ctx.translate(...at);
    if (p >= 1) {
      // It hangs on the hand that holds it, and drags behind.
      const { lean, sy } = this.#pose(holder, f);
      ctx.translate(lean * 160, (1 - sy) * 190);
      ctx.rotate(-lean * 1.4 + sway(f - grant.land, 13, 3.4) * 0.5 * -side);
      if (freeze !== null) ctx.translate(0, 12);
    } else {
      ctx.rotate(-side * Math.sin(p * Math.PI) * 0.9);
    }
    // The last moments of a key are not quiet.
    const alarm = left > 0 && left < 0.25 ? Math.sin(f * 46) * (0.25 - left) * 0.5 : 0;
    ctx.rotate(alarm);
    const died = f - lease.ends;
    const pop = died > 0 ? 1 - ring(died, 18, 7) * 0.22 : 1;
    // Whoever wakes with a dead key shows it around, sure that it is good.
    const woke = this.take.freezes.find((x) => x.node === holder && f >= x.end);
    const dt = woke === undefined || died <= 0 ? -1 : f - woke.end - 0.35;
    const proud = dt > 0 && dt < 1.8 ? Math.sin((dt / 0.6) * Math.PI) ** 2 * 0.4 : 0;
    key(ctx, left, (pop + proud) * lerp(1, 0.92, p));
    ctx.restore();
  }

  #page(ctx: Ctx, f: number) {
    const { pages } = this.take;
    const now = pages.findLastIndex(({ at }) => f >= at);
    const hit = f - pages[now]!.at;
    const squash = ring(hit, 17, 6) * 0.05;
    ctx.fillStyle = "#15232b2b";
    ctx.beginPath();
    ctx.ellipse(PAGE.x, FLOOR + 8, 168, 14, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 15;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(PAGE.x - 92, 742);
    ctx.lineTo(PAGE.x - 142, FLOOR + 6);
    ctx.moveTo(PAGE.x + 92, 742);
    ctx.lineTo(PAGE.x + 142, FLOOR + 6);
    ctx.stroke();
    ctx.save();
    ctx.translate(PAGE.x, PAGE.y + squash * 60);
    ctx.rotate(squash * 0.22);
    ctx.scale(1 + squash, 1 - squash);
    // Each version lies on the one before. Nobody looks underneath.
    for (let i = Math.max(0, now - 2); i <= now; i++) {
      ctx.save();
      ctx.rotate(tilt(i));
      this.sheet(ctx, pages[i]!.items, 1, i < now ? 0.14 : 0);
      ctx.restore();
    }
    const freeze = this.#frozen("storage", f);
    if (freeze !== null) {
      ctx.translate(0, -PAGE.h / 2 + 6);
      cap(ctx, freeze, f, 1.1);
    }
    ctx.restore();
  }

  sheet(ctx: Ctx, items: readonly string[], scale: number, dim = 0, extra?: [string, number]) {
    const { w, h } = PAGE;
    ctx.save();
    ctx.scale(scale, scale);
    ctx.fillStyle = "#15232b2e";
    ctx.fillRect(-w / 2 + 9, -h / 2 + 11, w, h);
    ctx.fillStyle = dim > 0 ? mix(cream, ink, dim) : cream;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    const list = extra === undefined ? items : [...items, extra[0]];
    for (const item of list) {
      const [x, y, size] = spots[item]!;
      const grown = extra?.[0] === item ? extra[1] : 1;
      if (grown <= 0) continue;
      ctx.save();
      ctx.translate((x - 0.5) * w, (y - 0.5) * h);
      const color = people[this.take.owners.get(item)!]!;
      picture(ctx, item, size * grown, dim > 0 ? mix(color, cream, 0.5) : color, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  #frozen(node: string, f: number): Freeze | null {
    // The cap is seen falling before it lands, and leaving after it is off.
    return (
      this.take.freezes.find((x) => x.node === node && f > x.start - 0.4 && f < x.end + 0.6) ?? null
    );
  }

  #pose(node: string, f: number) {
    const freeze = this.take.freezes.find((x) => x.node === node && f >= x.start && f < x.end);
    // A frozen actor is the only thing on stage that does not even breathe.
    const now = freeze?.start ?? f;
    const phase = chance(node.length * 7 + node.charCodeAt(node.length - 1)) * 6;
    let stretch = Math.sin(now * 2.5 + phase) * 0.012;
    let lean = Math.sin(now * 1.3 + phase) * 0.014;
    let hop = 0;
    const { x, side } = place(node);
    for (const flight of this.take.flights) {
      if (flight.from === node) {
        const dt = now - launch(flight);
        if (dt < -0.3 || dt > 1.4) continue;
        const [, target] = ends(flight);
        const toward = clamp((target[0] - x) / 400, -1, 1);
        const power = flight.tag === "add" || flight.tag === "write" ? 1.25 : 0.75;
        stretch += (ring(dt) * 0.12 - windUp(dt) * 0.17) * power;
        lean += (sway(dt, 11, 5) * 0.2 - windUp(dt) * 0.12) * toward * power;
      } else if (flight.to === node) {
        const dt = now - Math.max(flight.taken, flight.land);
        if (dt < 0 || dt > 1.6) continue;
        const [source] = ends(flight);
        const away = clamp((x - source[0]) / 400, -1, 1);
        stretch -= sway(dt, 16, 5.5) * 0.15;
        lean += sway(dt, 12, 5) * 0.09 * away;
        if (flight.tag === "result") hop = jump(dt);
      }
    }
    if (this.#direction.cheer !== undefined) {
      const dt = now - this.#direction.cheer - Math.abs(x - PAGE.x) / 2600;
      hop = Math.max(hop, jump(dt));
      stretch += ring(dt - 0.75, 16, 7) * -0.09 - windUp(dt - 0.05, 0.2) * 0.13;
    }
    const woken = this.take.freezes.find((x) => x.node === node && f >= x.end);
    if (woken !== undefined) {
      const dt = f - woken.end;
      stretch += ring(dt, 13, 4) * 0.17;
      lean += sway(dt, 24, 5) * 0.13;
    }
    if (freeze !== undefined) {
      const slump = outBack(between(f, freeze.start, freeze.start + 0.55), 2.6);
      stretch += lerp(0, -0.15, slump) - ring(f - freeze.start, 20, 9) * 0.1;
      lean = lerp(lean, -side * 0.1, slump);
    }
    const sy = clamp(1 + stretch, 0.62, 1.32);
    return { sy, sx: 1 / Math.sqrt(sy), lean, hop, asleep: freeze !== undefined };
  }

  /** What a node is looking at. */
  #interest(node: string, f: number): Point {
    if (this.#direction.gaze !== undefined) return this.#direction.gaze;
    const { freezes, flights, pages } = this.take;
    const drama = freezes.find((x) => x.node !== node && f > x.start + 0.08 && f < x.start + 1.3);
    if (drama !== undefined) return [place(drama.node).x, FLOOR - place(drama.node).height / 2];
    const loss = pages.find(({ at, lost }) => lost.length > 0 && f > at + 0.15 && f < at + 1.2);
    if (loss !== undefined) return [PAGE.x, PAGE.y + (f - loss.at) * 420];
    const mine = flights.findLast(
      (x) => (x.from === node || x.to === node) && f > launch(x) - 0.25 && f < x.land + 0.12,
    );
    if (mine !== undefined) return whereIs(mine, f, this.take).at;
    if (isClient(node)) {
      const asked = flights.findLast((x) => x.tag === "add" && x.from === node && f > x.land);
      const answered = flights.some((x) => x.tag === "result" && x.to === node && f > x.land);
      if (asked !== undefined && !answered) return [place(asked.to).x, FLOOR - 160];
      return [PAGE.x, PAGE.y];
    }
    const waits = this.take.jobs.some((x) => x.worker === node && f >= x.got && f < x.copied);
    const other = this.take.leases.find(
      (x) => x.holder !== node && f >= x.start && f < Math.min(x.returned, x.ends),
    );
    if (waits && other !== undefined) return keyHand(other.holder);
    return [PAGE.x, PAGE.y - 40];
  }

  actor(ctx: Ctx, node: string, f: number) {
    const { x, height, side } = place(node);
    const pose = this.#pose(node, f);
    ctx.save();
    ctx.translate(x, FLOOR);
    ctx.fillStyle = "#15232b2b";
    ctx.beginPath();
    const spread = isClient(node) ? 74 : 122;
    ctx.ellipse(0, 9, spread * pose.sx * (1 - pose.hop / 240), 15, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.translate(0, -pose.hop);
    ctx.transform(1, 0, -Math.tan(pose.lean), 1, 0, 0);
    ctx.scale(pose.sx, pose.sy);
    ctx.fillStyle = people[node] ?? ink;
    let face: Point;
    let eye = 12;
    if (node === "alice") {
      ctx.beginPath();
      ctx.moveTo(0, -178);
      ctx.lineTo(72, 0);
      ctx.lineTo(-72, 0);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, -162, 52, 0, Math.PI * 2);
      ctx.fill();
      face = [0, -164];
    } else if (node === "bob") {
      ctx.beginPath();
      ctx.roundRect(-58, -112, 116, 112, [30, 30, 6, 6]);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, -162, 52, 0, Math.PI * 2);
      ctx.fill();
      face = [0, -164];
    } else if (node === "worker1") {
      ctx.beginPath();
      ctx.roundRect(-82, -height, 164, height, [82, 82, 10, 10]);
      ctx.fill();
      face = [side * 12, -206];
      eye = 15;
    } else {
      ctx.beginPath();
      ctx.moveTo(-132, 0);
      ctx.bezierCurveTo(-160, -150, -86, -height, 0, -height);
      ctx.bezierCurveTo(86, -height, 160, -150, 132, 0);
      ctx.closePath();
      ctx.fill();
      face = [side * 14, -152];
      eye = 15;
    }
    this.#eyes(ctx, node, f, face, eye, pose.asleep);
    if (!isClient(node)) {
      const freeze = this.#frozen(node, f);
      if (freeze !== null) {
        ctx.translate(0, -height + 16);
        ctx.scale(side, 1);
        cap(ctx, freeze, f, node === "worker1" ? 0.98 : 1.18);
      }
    }
    ctx.restore();
  }

  #eyes(ctx: Ctx, node: string, f: number, [x, y]: Point, size: number, asleep: boolean) {
    const gap = size * 1.85;
    if (asleep) {
      ctx.strokeStyle = cream;
      ctx.lineWidth = size * 0.5;
      ctx.lineCap = "round";
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(x + side * gap, y - 3, size * 0.95, 0.25, Math.PI - 0.25);
        ctx.stroke();
      }
      return;
    }
    // Averaged over the last moments, so that a glance takes time.
    let dx = 0;
    let dy = 0;
    const samples = 5;
    const own = place(node);
    for (let i = 0; i < samples; i++) {
      const [tx, ty] = this.#interest(node, f - i * 0.028);
      const vx = tx - own.x;
      const vy = ty - (FLOOR + y);
      const length = Math.max(60, Math.hypot(vx, vy));
      dx += vx / length / samples;
      dy += vy / length / samples;
    }
    const beat = 2.7 + chance(node.charCodeAt(node.length - 1)) * 1.6;
    const blink = Math.abs(
      (((f + chance(node.charCodeAt(node.length - 1) + 5) * 3) % beat) + beat) % beat,
    );
    const woken = this.take.freezes.find((z) => z.node === node && f >= z.end && f < z.end + 0.7);
    const open = woken === undefined ? (blink < 0.11 ? 0.12 : 1) : 1.28;
    ctx.fillStyle = cream;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      const ex = x + dx * size * 1.5 + side * gap * (1 - Math.abs(dx) * 0.14);
      ctx.ellipse(ex, y + dy * size, size * 0.92, size * 1.12 * open, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** What a worker has in front of it: pictures it was given, and its copy of the page. */
  #belongings(ctx: Ctx, worker: string, f: number) {
    const mine = this.take.jobs.filter((job) => job.worker === worker);
    const [hx, hy] = sheetHand(worker);
    const { side } = place(worker);
    const pose = this.#pose(worker, f);
    const drag = pose.lean * 90;
    let ahead = 0;
    for (const job of mine) {
      if (f < job.got) continue;
      const work = job.written - job.copied;
      const adding =
        f < job.copied ? 0 : smooth(between(f, job.copied + work * 0.2, job.written - work * 0.2));
      const color = people[job.owner]!;
      if (f < job.copied || adding < 1) {
        const [cx, cy] = chest(worker);
        const [sx, sy, size] = spots[job.item]!;
        const target: Point = [hx + (sx - 0.5) * PAGE.w * HAND, hy + (sy - 0.5) * PAGE.h * HAND];
        const at: Point = [
          lerp(cx - side * ahead * QUEUE + drag * 0.4, target[0], adding),
          lerp(cy, target[1], adding) - Math.sin(adding * Math.PI) * 26,
        ];
        const pop = outBack(between(f, job.got, job.got + 0.24));
        if (f >= job.copied && f < job.written) this.#held(ctx, job.copy, hx + drag, hy, side, f);
        ctx.save();
        ctx.translate(...at);
        picture(ctx, job.item, lerp(37 * lerp(0.7, 1, pop), size * HAND, adding), color, 7);
        ctx.restore();
      } else if (f < job.written) {
        this.#held(ctx, [...job.copy, job.item], hx + drag, hy, side, f);
      }
      ahead += 1 - smooth(between(f, job.written, job.written + 0.35));
    }
  }

  #held(ctx: Ctx, items: string[], x: number, y: number, side: number, f: number) {
    ctx.save();
    ctx.translate(x, y + Math.sin(f * 3) * 3);
    ctx.rotate(side * 0.07);
    this.sheet(ctx, items, HAND);
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc((-side * PAGE.w * HAND) / 2, 24, 19, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  #flight(ctx: Ctx, flight: Flight, f: number) {
    const { tag, from, to, item, items, owner } = flight;
    if (tag === "add") this.#ask(ctx, flight, f);
    if (tag === "result" && f >= flight.land) this.#told(ctx, flight, f);
    if (tag === "granted" || f < launch(flight) || isPast(flight, f)) return;
    const { at, p } = whereIs(flight, f, this.take);
    ctx.save();
    ctx.translate(...at);
    const born = outBack(clamp(p * 5));
    const direction = Math.sign(place(to).x - place(from).x) || 1;
    if (tag === "add") {
      ctx.rotate(direction * Math.sin(p * Math.PI) * 0.7);
      picture(ctx, item, lerp(66, 37, p), people[owner]!, 9);
    } else if (tag === "acquire") {
      keyhole(ctx, born);
    } else if (tag === "release") {
      const lease = this.take.leases.find(({ n }) => n === flight.lease)!;
      ctx.rotate(direction * Math.sin(p * Math.PI) * 0.9);
      key(ctx, clamp((lease.ends - f) / (lease.ends - lease.start)), 0.92);
    } else if (tag === "read") {
      // A blank sheet: it only comes to copy.
      ctx.scale(born, born);
      ctx.rotate(0.12);
      ctx.beginPath();
      ctx.moveTo(-26, -34);
      ctx.lineTo(10, -34);
      ctx.lineTo(26, -18);
      ctx.lineTo(26, 34);
      ctx.lineTo(-26, 34);
      ctx.closePath();
      ctx.fillStyle = cream;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 6;
      ctx.lineJoin = "round";
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(10, -34);
      ctx.lineTo(10, -18);
      ctx.lineTo(26, -18);
      ctx.stroke();
    } else if (tag === "contents" || tag === "write") {
      const grown =
        tag === "write"
          ? down(flight, p) * lerp(1.18, 1, down(flight, p))
          : 1 - outCubic(clamp(p * 1.15));
      const n = this.take.pages.findIndex((page) => page.at === flight.taken);
      const rest = tag === "write" ? tilt(n) : 0;
      const wave = Math.sin(p * Math.PI) * direction * 0.16;
      ctx.rotate(lerp(place(tag === "write" ? from : to).side * 0.07, rest, grown) + wave);
      this.sheet(ctx, items, lerp(HAND, 1, grown) * (1 + Math.sin(p * Math.PI) * 0.05));
    } else if (tag === "saved") {
      ctx.scale(born, born);
      ctx.fillStyle = cream;
      ctx.beginPath();
      ctx.arc(0, 0, 30, 0, Math.PI * 2);
      ctx.fill();
      tick(ctx, 0.8);
    } else {
      ctx.rotate(-direction * Math.sin(p * Math.PI) * 0.5);
      ticket(ctx, lerp(0.4, 0.84, outCubic(p)));
    }
    ctx.restore();
  }

  /** The picture in the client's hands before it is thrown. */
  #ask(ctx: Ctx, flight: Flight, f: number) {
    const start = launch(flight);
    // One thing at a time: not before the last one has left the hands.
    const before = this.take.flights
      .filter((x) => x.tag === "add" && x.from === flight.from && x.start < flight.start)
      .map(launch);
    const from = Math.max(start - SHOW, ...before);
    if (f < from || f >= start) return;
    const shown = outBack(between(f, from, from + 0.32));
    const [x, y] = overhead(flight.from);
    const pose = this.#pose(flight.from, f);
    ctx.save();
    ctx.translate(x + pose.lean * 260, y + (1 - pose.sy) * 210);
    ctx.rotate(pose.lean * 2);
    picture(ctx, flight.item, 66 * shown, people[flight.owner]!, 9);
    ctx.restore();
  }

  #told(ctx: Ctx, flight: Flight, f: number) {
    const { flights } = this.take;
    const newer = flights.find(
      (x) =>
        f >= x.start - SHOW &&
        x.start > flight.start &&
        ((x.tag === "result" && x.to === flight.to && f >= x.land) ||
          (x.tag === "add" && x.from === flight.to)),
    );
    if (newer !== undefined) return;
    const [x, y] = overhead(flight.to);
    const pose = this.#pose(flight.to, f);
    ctx.save();
    ctx.translate(x + pose.lean * 260, y + 6 - pose.hop + (1 - pose.sy) * 210);
    ctx.rotate(-0.05 + pose.lean * 2 + sway(f - flight.land, 12, 4) * 0.16);
    ticket(ctx, 0.84);
    ctx.restore();
  }

  #names(ctx: Ctx, f: number) {
    const { names } = this.#direction;
    if (names === undefined || f < names[0] || f > names[1]) return;
    const tags: [string, number, number][] = [
      ["server", places.worker2!.x, 548],
      ["file", PAGE.x, 344],
      ["server", places.worker1!.x, 482],
    ];
    ctx.save();
    ctx.font = "800 46px Besley";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    tags.forEach(([text, x, y], i) => {
      const shown = outBack(between(f, names[0] + i * 0.14, names[0] + i * 0.14 + 0.3));
      const size = shown * (1 - smooth(between(f, names[1] - 0.2, names[1])));
      if (size <= 0) return;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(size, size);
      const width = ctx.measureText(text).width + 44;
      ctx.fillStyle = cream;
      ctx.beginPath();
      ctx.roundRect(-width / 2, -46, width, 64, 8);
      ctx.fill();
      blobDown(ctx);
      ctx.fillStyle = ink;
      ctx.fillText(text, 0, 0);
      ctx.restore();
    });
    ctx.restore();
  }

  /** What a write took away. */
  #falling(ctx: Ctx, f: number) {
    for (const { at, lost } of this.take.pages) {
      const since = f - at - 0.05;
      // Knocked out from under the paper, it stays for a moment as if nothing had happened.
      const hang = this.#direction.hang ?? 0;
      const dt = Math.max(0, since - hang);
      if (since < 0 || dt > 1.6) continue;
      const knocked = hang === 0 ? 0 : outCubic(clamp(since / 0.22)) * KNOCK;
      const red = hang === 0 ? clamp(dt * 14) : smooth(clamp((since - hang + 0.2) / 0.2));
      for (const item of lost) {
        const [x, y, size] = spots[item]!;
        ctx.save();
        ctx.translate(
          PAGE.x + (x - 0.5) * PAGE.w - knocked - (hang === 0 ? dt * 74 : 0),
          PAGE.y + (y - 0.5) * PAGE.h - dt * (hang === 0 ? 190 : 90) + dt * dt * 1050,
        );
        ctx.rotate(-dt * 1.7 - (knocked / KNOCK) * 0.16);
        picture(ctx, item, size, mix(people[this.take.owners.get(item)!]!, bad, red), 9);
        ctx.restore();
      }
    }
  }
}

/** From its place on the page to clear of the edge. */
const KNOCK = 188;
const tilt = (i: number) => (i <= 0 ? 0 : (chance(i * 3.3) - 0.5) * 0.075);

/** The tip under a name, towards whoever has it. */
function blobDown(ctx: Ctx) {
  ctx.beginPath();
  ctx.moveTo(-13, 16);
  ctx.lineTo(13, 16);
  ctx.lineTo(0, 32);
  ctx.closePath();
  ctx.fill();
}

/** Two hops, the second one smaller. */
function jump(dt: number): number {
  if (dt < 0.05 || dt > 0.75) return 0;
  if (dt < 0.45) return Math.sin(((dt - 0.05) / 0.4) * Math.PI) * 62;
  return Math.sin(((dt - 0.45) / 0.3) * Math.PI) * 22;
}

function cap(ctx: Ctx, { start, end }: Freeze, f: number, size: number) {
  ctx.save();
  if (f < start) {
    const p = between(f, start - 0.4, start);
    ctx.translate(lerp(60, 0, p), -900 * (1 - p * p));
    ctx.rotate(lerp(0.9, 0, p));
    nightcap(ctx, size, -0.5);
  } else if (f < end) {
    const dt = f - start;
    const squash = ring(dt, 18, 7) * 0.28;
    ctx.scale(1 + squash * 0.5, 1 - squash);
    nightcap(ctx, size, sway(dt, 9, 3.2) * 0.8 + 0.25);
  } else {
    const dt = f - end;
    ctx.translate(-dt * 520, -dt * 900 + dt * dt * 500);
    ctx.rotate(-dt * 7);
    nightcap(ctx, size, -0.6);
  }
  ctx.restore();
}
