import { clockThrough, steady } from "./clock.ts";
import { BEAT, HEIGHT, URL_ON_END_CARD, WIDTH } from "./config.ts";
import {
  between,
  chance,
  clamp,
  inCubic,
  inOut,
  lerp,
  outBack,
  outCubic,
  ring,
  smooth,
  sway,
} from "./ease.ts";
import {
  bad,
  cream,
  dusk,
  green,
  ink,
  lime,
  marigold,
  mix,
  people,
  shade,
  sky,
  violet,
} from "./palette.ts";
import { attempts, lucky, type Part, remaining, unlucky } from "./runs.ts";
import { type Ctx, delay, nightcap, picture, tick } from "./shapes.ts";
import { FLOOR, type Ground, PAGE, places, Stage } from "./stage.ts";
import { shoot } from "./take.ts";

/** Where each part starts, in beats. */
export const cue = {
  freeze: 25.5,
  expiry: 38.5,
  wake: 43.0,
  bird: 51.6,
  loss: 58.4,
  bob: 61.4,
  told: 62.4,
  gone: 64.4,
  rewind: 67.4,
  search: 71.5,
  same: 85.0,
  shrink: 89.5,
  three: 98.8,
  whatIf: 106.6,
  product: 116.1,
  end: 127,
  over: 136.3,
};
const seconds = (beat: number) => beat * BEAT;
export const DURATION = seconds(cue.over);

/** The run the film is about, told slowly. Left: ms in the trace. Right: beats. */
export const story = shoot(
  unlucky,
  clockThrough(unlucky, [
    [0, 3.5],
    [8.743, 5.5],
    [15.658, 9.0],
    [22.072, 10.75],
    [28.704, 12.25],
    [33.859, 13.75],
    [43.859, 16.0],
    [51.572, 17.5],
    [57.017, 18.5],
    [65.728, 20.0],
    [82, 22.5],
    [87.959, 24.5],
    [89.486, cue.freeze],
    [90.066, 28.0],
    [96.853, 29.5],
    [100.025, 30.5],
    [104, 31.25],
    [196.853, cue.expiry],
    [204.006, 40.0],
    [212.166, 41.5],
    [214.265, cue.wake],
    [220.841, 45.5],
    [224.115, 46.5],
    [230.841, 48.25],
    [232.232, 49.0],
    [237.942, cue.bird],
    [242.232, 54.4],
    [248.44, cue.loss],
    [253.37, cue.told],
  ]),
);
export const searchTakes = attempts.map((trace, i) =>
  shoot(trace, steady(trace, cue.search + 0.5 + i * 0.25, i < 12 ? 75 : 40)),
);
export const again = shoot(unlucky, steady(unlucky, cue.same, 253.37 / 2.75));
export const without = shoot(lucky, steady(lucky, cue.whatIf + 0.8, 317 / 6.6));

const stages = {
  story: new Stage(story, { names: [seconds(4.7), seconds(7.8)], hang: 0.6 }),
  search: searchTakes.map((take) => new Stage(take)),
  again: new Stage(again),
  without: new Stage(without, { cheer: seconds(cue.whatIf + 7.2) }),
  end: new Stage(
    {
      ...story,
      flights: [],
      freezes: [{ node: "worker2", start: (cue.end + 4) * BEAT, end: Number.POSITIVE_INFINITY }],
    },
    { gaze: [-400, 500] },
  ),
};

// ---------------------------------------------------------------------------------------------
// Camera

interface Shot {
  /** When the camera starts to move there, and when it arrives. Equal for a cut. */
  from: number;
  to: number;
  x: number;
  y: number;
  zoom: number;
}

/** A shot that keeps the floor where the words stand. */
const onFloor = (from: number, to: number, x: number, zoom: number, floor = FLOOR): Shot => ({
  from,
  to,
  x,
  y: FLOOR - (floor - HEIGHT / 2) / zoom,
  zoom,
});

const storyShots: Shot[] = [
  onFloor(0, 0, -50, 2.5, 1010),
  onFloor(3.0, 5.5, 960, 1),
  onFloor(8.1, 10.1, 1110, 1.17),
  onFloor(13.5, 15.3, 1190, 1.56),
  onFloor(20.3, 22.3, 960, 1),
  onFloor(cue.freeze, cue.freeze, 560, 1.95),
  onFloor(28.0, 30.0, 800, 1.14),
  onFloor(33.5, 35.5, 500, 1.95),
  onFloor(cue.expiry - 0.1, cue.expiry + 1.1, 1130, 1.18),
  onFloor(cue.wake - 0.25, cue.wake - 0.25, 600, 1.8),
  onFloor(46.0, 47.8, 960, 1.05),
  onFloor(52.2, 54.6, 770, 1.8),
  onFloor(cue.bob, cue.bob, 2260, 1.3),
];

function look(ctx: Ctx, shots: Shot[], beat: number, kick = 0) {
  let { x, y, zoom } = shots[0]!;
  for (const shot of shots.slice(1)) {
    const p = shot.to === shot.from ? Number(beat >= shot.to) : between(beat, shot.from, shot.to);
    const eased = inOut(p);
    x = lerp(x, shot.x, eased);
    y = lerp(y, shot.y, eased);
    zoom = lerp(zoom, shot.zoom, eased);
  }
  ctx.translate(WIDTH / 2, HEIGHT / 2);
  ctx.scale(zoom * (1 + kick), zoom * (1 + kick));
  ctx.translate(-x, -y);
}

// ---------------------------------------------------------------------------------------------
// Words

interface Words {
  text: string;
  from: number;
  to: number;
  x?: number;
  y?: number;
  size?: number;
  color?: string;
  /** Without any movement, for the moment when moving would be wrong. */
  still?: boolean;
  /** Between letters, in ems. */
  spacing?: number;
}

export const words: Words[] = [
  { text: "Alice adds a sun.", from: 0.3, to: 2.55, y: 580, size: 128 },
  { text: "Two servers share one file.", from: 3.9, to: 7.5 },
  { text: "One takes the key,", from: 8.1, to: 10.9 },
  { text: "copies the file,", from: 11.5, to: 13.9 },
  { text: "adds the sun,", from: 14.3, to: 16.4 },
  { text: "and puts it back.", from: 16.9, to: 19.9 },
  { text: "Alice adds a boat. Bob adds a bird.", from: 20.6, to: 24.7 },
  { text: "One server falls asleep.", from: 26.5, to: 30.1 },
  { text: "The other one waits.", from: 30.6, to: 33.5 },
  { text: "So the key has a time limit.", from: 34.1, to: 38.2 },
  { text: "Time’s up. The next one gets it.", from: 38.7, to: 42.1 },
  { text: "It still thinks it has the key.", from: 43.4, to: 47.0 },
  { text: "Both have copied the same file.", from: 47.5, to: 51.2 },
  { text: "Bob’s bird goes on.", from: 51.7, to: 54.1 },
  { text: "The old copy goes over it.", from: 54.6, to: 57.9 },
  {
    ...{ text: "Bob is told: saved.", from: cue.told + 0.3, to: cue.rewind },
    ...{ x: 760, y: 420, size: 112, color: cream, still: true },
  },
  {
    ...{ text: "The bird is gone.", from: cue.gone, to: cue.rewind },
    ...{ x: 760, y: 560, size: 112, color: cream, still: true },
  },
  { text: "Could you make it happen again?", from: cue.rewind + 0.45, to: cue.search - 0.7 },
  { text: "What if nobody had fallen asleep?", from: cue.whatIf + 0.2, to: cue.whatIf + 5.3 },
  { text: "Everything stays.", from: cue.whatIf + 5.9, to: cue.product - 0.7 },
];

function setType(ctx: Ctx, size: number, weight = 800, spacing = -0.022) {
  ctx.font = `${weight} ${size}px Besley`;
  ctx.letterSpacing = `${size * spacing}px`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

/** Words push up from behind an edge one after another, and drop back behind it. */
function say(ctx: Ctx, beat: number, item: Words) {
  const { text, from, to, x = 112, y = 988, size = 92, color = ink, still = false, spacing } = item;
  if (beat < from || beat > to + 0.6) return;
  if (still && beat > to) return;
  ctx.save();
  setType(ctx, size, 800, spacing);
  ctx.fillStyle = color;
  let at = x;
  const space = ctx.measureText(" ").width;
  text.split(" ").forEach((word, i) => {
    const width = ctx.measureText(word).width;
    const seconds = (beat - from) * BEAT - (still ? 0 : i * 0.055);
    const rise = still ? 1 : outBack(clamp(seconds / 0.42), 1.5);
    const leave = still ? 0 : inCubic(clamp(((beat - to) * BEAT - i * 0.02) / 0.2));
    if (seconds >= 0 && leave < 1) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(at - size, y - size * 1.1, width + size * 2, size * 1.42);
      ctx.clip();
      ctx.fillText(word, at, y + (1 - rise + leave) * size * 1.35);
      ctx.restore();
    }
    at += width + space;
  });
  ctx.restore();
}

// ---------------------------------------------------------------------------------------------
// Scenes

const burstAt = (beat: number, start: number, length = 0.8) =>
  outCubic(between(beat, start, start + length));
const middle = (node: string): [number, number] => {
  const { x, height } = places[node]!;
  return [x, FLOOR - height / 2];
};

/** The colour of the story. Each change belongs to an event. */
function storyGround(beat: number): Ground {
  if (beat >= cue.loss) {
    const share = burstAt(beat, cue.loss, 0.6);
    return { paper: violet, burst: { paper: bad, at: [PAGE.x, PAGE.y], share } };
  }
  if (beat >= cue.wake) {
    const share = burstAt(beat, cue.wake);
    return { paper: dusk, burst: { paper: violet, at: middle("worker2"), share } };
  }
  if (beat >= cue.freeze) {
    const falling = smooth(between(beat, 31.25, cue.expiry));
    const paper = mix(sky, dusk, falling);
    return {
      paper: marigold,
      burst: { paper, at: middle("worker2"), share: burstAt(beat, cue.freeze) },
    };
  }
  return { paper: marigold };
}

function tell(ctx: Ctx, beat: number) {
  const f = seconds(beat);
  const hit = (at: number) => ring(f - seconds(at), 26, 7);
  ctx.save();
  look(ctx, storyShots, beat, hit(cue.loss) * 0.045 + hit(cue.freeze) * 0.03);
  const ground = storyGround(beat);
  if (beat < cue.bob) {
    stages.story.draw(ctx, f, ground);
  } else {
    // Only Bob. Red is all there is around him.
    ctx.fillStyle = bad;
    ctx.fillRect(-4000, -4000, 12_000, 12_000);
    ctx.fillStyle = cream;
    ctx.beginPath();
    ctx.arc(places.bob!.x, 700, 246, 0, Math.PI * 2);
    ctx.fill();
    stages.story.client(ctx, "bob", f);
  }
  ctx.restore();
  if (beat >= cue.gone && beat < cue.rewind) {
    // The shape of what is missing.
    ctx.save();
    ctx.translate(1560, 770);
    ctx.setLineDash([0.09, 0.075]);
    ctx.lineDashOffset = -(f % 100) * 0.06;
    picture(ctx, "item1", 128, bad, 5);
    ctx.restore();
  }
}

const papers = [marigold, sky, green, violet, lime];
/** Neighbours differ. */
const paperOf = (i: number) => papers[((i % 4) + Math.floor(i / 4) * 2) % 5]!;

function cell(ctx: Ctx, columns: number, i: number, paint: () => void) {
  const scale = 1 / columns;
  ctx.save();
  ctx.translate((i % columns) * WIDTH * scale, Math.floor(i / columns) * HEIGHT * scale);
  ctx.scale(scale, scale);
  ctx.beginPath();
  // Half a pixel more, against seams.
  ctx.rect(0, 0, WIDTH + columns / 2, HEIGHT + columns / 2);
  ctx.clip();
  paint();
  ctx.restore();
}

function seek(ctx: Ctx, beat: number) {
  const f = seconds(beat);
  const broke = searchTakes[12]!.end;
  ctx.fillStyle = shade(marigold);
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.save();
  // In the end the camera goes into the cell of run 13, in the bottom left corner.
  const zoom = 4 ** inOut(between(beat, cue.same - 1.2, cue.same));
  ctx.translate(0, HEIGHT);
  ctx.scale(zoom, zoom);
  ctx.translate(0, -HEIGHT);
  searchTakes.forEach((take, i) => {
    const opens = cue.search + i * 0.25;
    if (beat < opens) return;
    const paper = paperOf(i);
    cell(ctx, 4, i, () => {
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, WIDTH * 1.1, HEIGHT * 1.1);
      const isLoser = i === 12;
      const wiped = take.pages.at(-1)!.at / BEAT;
      const share = isLoser ? burstAt(beat, wiped, 0.7) : 0;
      stages.search[i]!.draw(ctx, f, {
        paper,
        burst: { paper: bad, at: [PAGE.x, PAGE.y], share },
      });
      if (!isLoser) {
        const last = Math.max(
          ...take.flights
            .filter(({ tag, taken }) => tag === "result" && taken < 1e9)
            .map((x) => x.land),
        );
        const stamp = outBack(clamp((f - last - 0.15) / 0.3), 2.4);
        if (stamp > 0) {
          ctx.save();
          ctx.translate(1640, 230);
          ctx.beginPath();
          ctx.arc(0, 0, 150 * stamp, 0, Math.PI * 2);
          ctx.fillStyle = cream;
          ctx.fill();
          tick(ctx, 4.6 * stamp);
          ctx.restore();
        }
      }
      // The number stands in front until the run begins, and then rises out of the way.
      const gone = inCubic(between(beat, opens + 0.75, opens + 1.35));
      if (gone < 1) {
        ctx.fillStyle = paper;
        ctx.fillRect(0, -HEIGHT * gone, WIDTH, HEIGHT);
        const pop = outBack(between(beat, opens, opens + 0.5));
        setType(ctx, 780 * pop, 900);
        ctx.textAlign = "center";
        ctx.fillStyle = ink;
        ctx.fillText(String(i + 1), WIDTH / 2, 800 - HEIGHT * gone);
      }
    });
  });
  // The last three cells are for words.
  const strip = { x: WIDTH / 4, y: (HEIGHT * 3) / 4, w: (WIDTH * 3) / 4, h: HEIGHT / 4 };
  ctx.fillStyle = cream;
  const open = inOut(between(beat, cue.search, cue.search + 0.8));
  ctx.fillRect(strip.x + strip.w * (1 - open), strip.y, strip.w * open, strip.h);
  const line = (text: string, y: number, from: number, to: number, size = 74) =>
    say(ctx, beat, { text, x: strip.x + 56, y: strip.y + y, size, from, to });
  line("badluck runs your servers in simulation,", 118, cue.search + 0.6, cue.search + 5.6, 61);
  line("with new bad luck each time.", 206, cue.search + 1.4, cue.search + 5.6, 61);
  line("Twelve runs survive it.", 170, cue.search + 6.2, broke / BEAT - 0.9, 104);
  line("Run 13.", 196, broke / BEAT + 0.05, 200, 190);
  ctx.restore();
}

function repeat(ctx: Ctx, beat: number) {
  const share = burstAt(beat, again.pages.at(-1)!.at / BEAT, 0.5);
  [marigold, sky, violet, green].forEach((paper, i) => {
    cell(ctx, 2, i, () => {
      stages.again.draw(ctx, seconds(beat), {
        paper,
        burst: { paper: bad, at: [PAGE.x, PAGE.y], share },
      });
    });
  });
  // A band across the middle, over every copy alike.
  const drop = outBack(between(beat, cue.same + 0.3, cue.same + 1), 1.2);
  const close = inCubic(between(beat, cue.shrink - 0.4, cue.shrink));
  ctx.save();
  ctx.translate(WIDTH * close, 0);
  ctx.fillStyle = cream;
  ctx.fillRect(WIDTH * (drop - 1), 454, WIDTH, 172);
  say(ctx, beat, {
    text: "The same bad luck, every time.",
    x: 112,
    y: 574,
    size: 92,
    from: cue.same + 0.6,
    to: 200,
  });
  ctx.restore();
}

/** When each step of the shrinker is shown, in beats. */
export const cuts = [92.7, 93.5, 94.3, 95, 95.65, 96.25, 96.85, 97.5, 98.2];

/** The parts of the run by kind, each kind with its place, and its name beneath. */
const kinds = [
  { kind: "op", one: "request", many: "requests", x: 150, y: 140, step: 118, label: 262 },
  { kind: "pause", one: "freeze", many: "freezes", x: 830, y: 152, step: 180, label: 262 },
  { kind: "delay", one: "delay", many: "delays", x: 138, y: 372, step: 104, label: 712 },
] as const;
const PER_ROW = 10;

function seatOf(piece: Part): { x: number; y: number; order: number } {
  const row = kinds.find(({ kind }) => kind === piece.kind)!;
  const i = remaining[0]!.filter(({ kind }) => kind === piece.kind).indexOf(piece);
  const order = kinds.indexOf(row) * 6 + i;
  return {
    x: row.x + (i % PER_ROW) * row.step,
    y: row.y + Math.floor(i / PER_ROW) * 112,
    order,
  };
}

/** When each of the last three is lifted off and put back. The freeze stays away. */
export const lifts = [101.8, 103.1, 104.6];

function part(ctx: Ctx, { kind, item, client }: Part, size: number) {
  if (kind === "op") picture(ctx, item!, 50 * size, people[client!]!, 8 * size);
  else if (kind === "pause") nightcap(ctx, 0.72 * size, 0.2);
  else delay(ctx, 1.08 * size);
}

function strip(ctx: Ctx, beat: number) {
  const f = seconds(beat);
  ctx.fillStyle = lime;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const step = cuts.filter((at) => beat >= at).length;
  const gather = inOut(between(beat, cue.three - 0.5, cue.three + 0.7));
  const left = remaining[step]!;
  const survivors = remaining.at(-1)!;
  // The number stands beside the three until they are tried one by one.
  const spread = inOut(between(beat, 100.6, 101.4));
  for (const piece of remaining[0]!) {
    const { x: homeX, y: homeY, order } = seatOf(piece);
    const enters = cue.shrink - 0.15 + order * 0.03;
    const arrive = outBack(between(beat, enters, enters + 0.5));
    const fate = remaining.findIndex((parts) => !parts.some(({ id }) => id === piece.id));
    const falls = fate < 0 ? Number.POSITIVE_INFINITY : cuts[fate - 1]!;
    const dt = f - seconds(falls) - chance(order) * 0.1;
    if (dt > 1.1) continue;
    const jolt = step === 0 ? 0 : sway(f - seconds(cuts[step - 1]!), 30, 9);
    let [x, y] = [homeX, homeY];
    let angle = Math.sin(f * 1.6 + order) * 0.05 + jolt * 0.12 * (order % 2 ? 1 : -1);
    let size = arrive;
    if (dt > 0) {
      x += (chance(order + 40) - 0.5) * 300 * dt;
      y += -260 * dt + 2300 * dt * dt;
      angle += (chance(order + 9) - 0.5) * 9 * dt;
    } else {
      const place = survivors.findIndex(({ id }) => id === piece.id);
      if (place >= 0) {
        const isCap = piece.kind === "pause";
        x = lerp(x, lerp([250, 690, 1100][place]!, [370, 920, 1420][place]!, spread), gather);
        y = lerp(y, isCap ? 520 : 450, gather) - Math.sin(gather * Math.PI) * 60;
        const breath = 1 + Math.sin(f * 2.4 + place) * 0.012;
        size *= lerp(1, (isCap ? 3.3 : 3.6) * lerp(0.88, 1, spread), gather) * breath;
        const lifted = lifts[place]!;
        const crouch = Math.sin(between(beat, lifted - 0.35, lifted) * Math.PI) * 34;
        const up = inOut(between(beat, lifted, lifted + 0.45));
        const down = isCap ? 0 : outBack(between(beat, lifted + 0.8, lifted + 1.35), 1.2);
        y += crouch - (up - down) * 900;
        angle -= (up - down) * 0.5;
      }
    }
    if (size <= 0) continue;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle * (1 - gather * 0.6));
    part(ctx, piece, size);
    ctx.restore();
  }
  // The floor is in front, so that what falls does not fall on the words.
  ctx.fillStyle = shade(lime);
  ctx.fillRect(0, FLOOR, WIDTH, HEIGHT);
  const leaves = inCubic(between(beat, 100.5, 101));
  if (leaves < 1) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.fillStyle = ink;
    for (const { kind, one, many, x, label } of kinds) {
      const count = left.filter((piece) => piece.kind === kind).length;
      const from = cue.shrink + 0.6 + kinds.findIndex((k) => k.kind === kind) * 0.45;
      if (count === 0 || beat < from || gather > 0) continue;
      setType(ctx, 54, 700);
      ctx.fillText(`${count} ${count === 1 ? one : many}`, x - 40, label);
    }
    const since = step === 0 ? f - seconds(cue.shrink + 0.1) : f - seconds(cuts[step - 1]!);
    const bump = ring(since, 20, 9) * 0.09;
    ctx.beginPath();
    ctx.rect(0, 0, WIDTH, FLOOR);
    ctx.clip();
    ctx.translate(1850, 640 + leaves * 700);
    ctx.scale(1 + bump, 1 - bump);
    setType(ctx, 480, 900);
    ctx.textAlign = "right";
    if (beat > cue.shrink + 0.1) ctx.fillText(String(left.length), 0, 0);
    ctx.restore();
  }
  say(ctx, beat, { text: "Run 13 had 36 parts.", from: cue.shrink + 0.4, to: 92.4 });
  say(ctx, beat, { text: "badluck drops what did not matter.", from: 93, to: 98.1 });
  say(ctx, beat, { text: "Three did.", from: cue.three + 0.1, to: 100.8 });
  const every = "Take any one away: it doesn’t happen.";
  say(ctx, beat, { text: every, from: 101.3, to: cue.whatIf - 0.7, size: 82 });
}

const whatIfShots: Shot[] = [
  onFloor(0, 0, 960, 1),
  onFloor(cue.whatIf + 5.4, cue.whatIf + 7, 960, 1.42),
];

function spare(ctx: Ctx, beat: number) {
  ctx.save();
  look(ctx, whatIfShots, beat);
  stages.without.draw(ctx, seconds(beat), { paper: green });
  ctx.restore();
}

/** Captured from the running website by `scripts/capture.ts`, in the order shown. */
export const screens: { steps: HTMLImageElement[]; change: HTMLImageElement | null } = {
  steps: [],
  change: null,
};
const SITE = "#8cc8f0";
const BAND = 902;
/** Where things are in the pictures, in the pixels of a page 1280 wide. */
const spotsOnSite = { item: [172, 38, 215, 59], comparedFreeze: [418, 366] } as const;

function product(ctx: Ctx, beat: number) {
  ctx.fillStyle = SITE;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const { steps, change } = screens;
  const since = beat - cue.product;
  const undo = 5.2;
  const f = seconds(beat);
  // `zoom` 1.5 shows the page at full width.
  const show = (image: HTMLImageElement, zoom: number, left: number, top: number) => {
    const height = (image.naturalHeight / image.naturalWidth) * 1280;
    ctx.drawImage(image, -left * zoom, -top * zoom, 1280 * zoom, height * zoom);
  };
  const sticker = (x: number, y: number, size: number, angle: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    nightcap(ctx, size, Math.sin(f * 2.4) * 0.12);
    ctx.restore();
  };
  if (since < undo) {
    // What the tool says about it. What it calls item1 is the bird.
    const last = steps.at(-1);
    const zoom = 2.86;
    const top = -36;
    if (last !== undefined) show(last, zoom, 34, top);
    const lands = outBack(between(since, 1.6, 2.1), 1.4);
    if (lands > 0) {
      const [left, over, right, under] = spotsOnSite.item.map((v, i) =>
        i % 2 === 0 ? (v - 34) * zoom : (v - top) * zoom,
      ) as [number, number, number, number];
      const [bx, by] = [1010, over - 62];
      const drawn = inOut(between(since, 2, 2.7));
      ctx.strokeStyle = people.bob!;
      ctx.lineWidth = 6;
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(bx, over);
      ctx.lineTo(lerp(bx, right, drawn), over);
      ctx.stroke();
      if (drawn === 1) ctx.strokeRect(left, over, right - left, under - over);
      ctx.save();
      ctx.translate(bx, by - (1 - lands) * 420);
      ctx.rotate(-0.1 + sway(f - seconds(cue.product + 2), 12, 4) * 0.15);
      picture(ctx, "item1", 78, people.bob!, 10);
      ctx.restore();
    }
  } else if (change !== null) {
    // The same place in both runs: first the one that broke, then the one below it.
    const down = inOut(between(since, undo + 2.3, undo + 3.2));
    const zoom = lerp(2.2, 2.65, down);
    const [x, y] = [34, lerp(56, 380, down)];
    show(change, zoom, x, y);
    const off = clamp((since - undo - 1.5) / 0.8);
    const [fx, fy] = spotsOnSite.comparedFreeze;
    const crouch = Math.sin(clamp(off * 3) * Math.PI) * 16;
    const gone = inCubic(clamp((off - 0.3) / 0.7)) * 1300;
    if (off < 1) sticker((fx - x) * zoom, (fy - 12 - y) * zoom + crouch - gone, 0.62, -0.06 - off);
  }
  ctx.fillStyle = cream;
  ctx.fillRect(0, BAND, WIDTH, HEIGHT);
  const y = 1022;
  const at = cue.product;
  say(ctx, beat, {
    text: "The real tool: see what broke, and when.",
    from: at + 0.2,
    to: at + undo - 0.7,
    y,
    size: 82,
  });
  say(ctx, beat, {
    text: "Undo the freeze: nothing breaks.",
    from: at + undo + 0.2,
    to: cue.end - 0.7,
    y,
  });
}

function finish(ctx: Ctx, beat: number) {
  const f = seconds(beat);
  const since = beat - cue.end;
  ctx.fillStyle = marigold;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = shade(marigold);
  ctx.fillRect(0, FLOOR, WIDTH, HEIGHT);
  const hit = f - seconds(cue.end + 4);
  const shake = ring(hit, 24, 7);
  setType(ctx, 346, 900);
  ctx.fillStyle = ink;
  let x = 92;
  [..."badluck"].forEach((letter, i) => {
    const age = (since - 0.4 - i * 0.12) * BEAT;
    const width = ctx.measureText(letter).width;
    if (age > 0) {
      const rise = outBack(clamp(age / 0.45), 1.6);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x - 60, 0, width + 120, 460);
      ctx.clip();
      const knock = shake * (i + 1) * -2.4;
      ctx.fillText(letter, x, 352 + (1 - rise) * 440 + knock);
      ctx.restore();
    }
    x += width;
  });
  ctx.save();
  const enter = outBack(between(since, 0.2, 1.1), 1.1);
  ctx.translate(1625 + (1 - enter) * 700, FLOOR);
  ctx.scale(1.2, 1.2);
  ctx.translate(-places.worker2!.x, -FLOOR);
  stages.end.actor(ctx, "worker2", f);
  ctx.restore();
  const line = (text: string, y: number, from: number, size: number, spacing?: number) =>
    say(ctx, beat, { text, from: cue.end + from, to: 300, y, size, ...(spacing && { spacing }) });
  line("Bad luck, on demand.", 548, 2.4, 106);
  // What it is, in the words of the readme.
  line("It runs your servers in simulation", 660, 4.6, 54);
  line("until something breaks. Open source, MIT.", 734, 5.2, 54);
  // Where the words of the film always stand. Set wider than those, to be typed letter by letter.
  if (URL_ON_END_CARD !== null) {
    line(URL_ON_END_CARD.replace(/^https:\/\/|\/$/g, ""), 976, 3, 88, 0.004);
  }
}

/** Draws one frame. The same `t`, in seconds, always gives the same picture. */
export function draw(ctx: Ctx, t: number) {
  const beat = t / BEAT;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (beat < cue.rewind) tell(ctx, beat);
  else if (beat < cue.search) {
    const p = between(beat, cue.rewind, cue.search - 0.4);
    tell(ctx, lerp(cue.bob - 0.1, 5.5, smooth(p)));
  } else if (beat < cue.same) seek(ctx, beat);
  else if (beat < cue.shrink) repeat(ctx, beat);
  else if (beat < cue.whatIf) strip(ctx, beat);
  else if (beat < cue.product) spare(ctx, beat);
  else if (beat < cue.end) product(ctx, beat);
  else finish(ctx, beat);
  for (const item of words) say(ctx, beat, item);
}
