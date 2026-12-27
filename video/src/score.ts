import { BEAT } from "./config.ts";
import { chance } from "./ease.ts";
import { again, cue, cuts, DURATION, lifts, searchTakes, story, without } from "./film.ts";
import { remaining } from "./runs.ts";
import type { Take } from "./take.ts";

/**
 * The music is the trace. Each place on stage has a pitch, and sounds when a message reaches it.
 * The bass belongs to whoever holds the key: its pulse is their heartbeat, so a frozen holder is
 * a missing beat, and two workers who both believe they have the key are two basses that do not
 * go together. Replaying a run replays its music; shrinking it leaves the notes that matter.
 */
export type Voice = "wood" | "bell" | "bass" | "tick" | "thud" | "pad" | "paper" | "swell";

export interface Note {
  voice: Voice;
  /** Seconds of film. */
  at: number;
  /** MIDI number. For voices without a pitch, how high they are. */
  pitch: number;
  gain: number;
  /** From -1, left, to 1. Where it happens on screen. */
  pan: number;
  /** Seconds, for voices that are held. */
  length: number;
}

const pitches: Record<string, number> = {
  storage: 66,
  worker1: 69,
  worker2: 71,
  lock: 74,
  bob: 76,
  alice: 81,
};
const pans: Record<string, number> = {
  alice: -0.7,
  worker2: -0.35,
  storage: 0,
  lock: 0,
  worker1: 0.35,
  bob: 0.7,
};
const D = 38;
const B = 35;
const G = 31;
/** What is under the melody while a worker holds the key. */
const roots: Record<string, number> = { worker1: D, worker2: B };

interface Mix {
  gain: number;
  from: number;
  to: number;
  shift?: number;
  pan?: number;
  /** Leaves out the bass and the pads. */
  light?: boolean;
  /** Only these messages. */
  only?: string[];
}

/** The music of one take between two moments of the film. */
function play(take: Take, { gain, from, to, shift = 0, pan, light = false, only }: Mix): Note[] {
  const notes: Note[] = [];
  const add = (voice: Voice, at: number, pitch: number, loud: number, side = 0, length = 0) => {
    if (at < from || at >= to) return;
    notes.push({ voice, at, pitch: pitch + shift, gain: gain * loud, pan: pan ?? side, length });
  };
  for (const flight of take.flights) {
    const at = Math.max(flight.taken, flight.land);
    if (!Number.isFinite(at) || only?.includes(flight.tag) === false) continue;
    const pitch = pitches[flight.to]!;
    const side = pans[flight.to]!;
    if (flight.tag === "result") {
      // A promise is a small chord.
      add("bell", at, pitch, 0.5, side);
      add("bell", at + BEAT / 4, pitch + 5, 0.4, side);
    } else if (flight.tag === "write") {
      add("wood", at, pitch, 0.9, side);
      add("wood", at, pitch - 12, 0.7, side);
      add("paper", at, 0, 0.5, side);
    } else if (flight.tag === "granted") {
      add("bell", at, pitch - 12, 0.36, side);
      add("wood", at, pitch, 0.6, side);
    } else {
      add("wood", at, pitch, 0.72, side);
    }
    if (flight.tag === "add")
      add("wood", flight.start, pitches[flight.from]!, 0.6, pans[flight.from]);
  }
  for (const { start, end } of take.freezes) {
    add("thud", start, 40, 1);
    if (Number.isFinite(end)) add("wood", end, 78, 0.5);
  }
  if (light) return notes;
  for (const lease of take.leases) {
    const freeze = take.freezes.find(({ node }) => node === lease.holder);
    const stops = Math.min(lease.returned, lease.ends + (lease.returned < 1e9 ? 0 : 3), to);
    const root = roots[lease.holder]!;
    for (let at = beatAfter(lease.start); at < stops; at += BEAT) {
      const isAsleep = freeze !== undefined && at >= freeze.start - 0.01 && at < freeze.end;
      const isDead = at >= lease.ends;
      // The heart of a frozen worker does not beat. All that is heard is its key running out.
      if (!isAsleep) add("bass", at, isDead ? root + 1 : root, isDead ? 0.6 : 0.8);
      if (!isDead && isAsleep) {
        const urgent = (at - lease.start) / (lease.ends - lease.start);
        add("tick", at, 84, 0.3 + urgent * 0.35);
        if (urgent > 0.45) add("tick", at + BEAT / 2, 79, 0.3 + urgent * 0.3);
      }
    }
    if (freeze === undefined || lease.start > freeze.end || lease.start < freeze.start - 1) {
      const length = Math.min(stops, lease.ends) - lease.start;
      for (const step of [24, 31, 36]) add("pad", lease.start, root + step, 0.3, 0, length);
    }
  }
  return notes;
}

const beatAfter = (at: number) => Math.ceil(at / BEAT - 0.02) * BEAT;

export function compose(): Note[] {
  const s = (beat: number) => beat * BEAT;
  const notes: Note[] = [];
  const add = (voice: Voice, beat: number, pitch: number, gain: number, pan = 0, length = 0) =>
    notes.push({ voice, at: s(beat), pitch, gain, pan, length: s(length) });

  // The story, up to the loss. Then only what Bob is told, on nothing.
  add("bell", 0.5, 81, 0.4, -0.5);
  add("bell", 1.25, 78, 0.3, -0.5);
  add("wood", 2.5, 74, 0.5, -0.5);
  for (const step of [24, 31, 36]) add("pad", 0.0, G + step, 0.24, 0, 8.4);
  for (let beat = 3.5; beat < 9; beat++) add("bass", beat, G, 0.6);
  for (const beat of [20.5, 21.5, 22.5, 23.5, 24.5]) add("bass", beat, G, 0.6);
  for (const step of [24, 31, 38]) add("pad", 20.0, G + step, 0.26, 0, 5.3);
  // Before the old copy comes down, everything holds its breath.
  const breath = s(54.0);
  notes.push(...play(story, { gain: 1, from: 0, to: breath }));
  for (const step of [36, 37]) add("pad", 54.6, B + step, 0.17, 0, 3.4);
  for (const beat of [54.9, 55.9, 56.9, 57.4, 57.9]) add("bass", beat, B + 1, 0.42);
  // While it sleeps: hardly anything.
  for (const step of [36, 42]) add("pad", 29.5, B + step, 0.13, -0.3, 8);
  add("thud", cue.loss, 28, 1.5);
  add("paper", cue.loss, 0, 1);
  add("bell", cue.told, 76, 0.55, -0.4);
  add("bell", cue.told + 0.25, 81, 0.45, -0.4);
  add("bell", cue.gone, 66, 0.34, 0.3);
  add("pad", cue.gone, 47, 0.3, 0, 3);

  // Backwards: the same notes, last one first, each swelling up instead of dying away.
  const back = play(story, { gain: 0.55, from: s(3.5), to: s(cue.loss), light: true });
  const [a, b] = [s(cue.rewind + 0.2), s(cue.search - 0.3)];
  for (const note of back) {
    const p = 1 - (note.at - s(3.5)) / (s(cue.loss) - s(3.5));
    const at = a + p * (b - a);
    if (note.voice === "wood") notes.push({ ...note, voice: "swell", at, length: 0.16 });
  }

  // Thirteen runs at once are a crowd. Each sits where its picture is.
  const broke = searchTakes[12]!.pages.at(-1)!.at / BEAT;
  searchTakes.forEach((take, i) => {
    const pan = ((i % 4) - 1.5) * 0.5;
    add(
      "wood",
      cue.search + i * 0.25,
      62 + [0, 2, 4, 7, 9][i % 5]! + 12 * Math.floor(i / 5),
      0.62,
      pan,
    );
    const end = i === 12 ? take.end : s(broke);
    notes.push(
      ...play(take, { gain: 0.24, from: 0, to: end, light: true, pan, only: ["granted", "write"] }),
    );
  });
  for (let beat = cue.search; beat < broke - 0.4; beat++) {
    const root = [D, B, G, G][Math.floor((beat - cue.search) / 2.5) % 4]!;
    add("bass", beat, root, 0.72);
    if ((beat - cue.search) % 2.5 === 0) {
      for (const step of [24, 31, 36]) add("pad", beat, root + step, 0.26, 0, 2.5);
    }
  }
  add("thud", broke, 28, 1.3);
  add("bell", broke + 0.75, 76, 0.4);

  // The same run in four places. The same notes, an octave apart.
  const slammed = again.pages.at(-1)!.at;
  notes.push(...play(again, { gain: 0.72, from: again.start, to: slammed - 0.001 }));
  notes.push(
    ...play(again, { gain: 0.26, from: again.start, to: slammed, shift: 12, light: true }),
  );
  add("thud", slammed / BEAT, 28, 1.3);
  add("paper", slammed / BEAT, 0, 0.8);

  // One note for each part that is left: a cloud, then fewer and fewer.
  const scale = [62, 64, 66, 69, 71, 74, 76, 78, 81, 83];
  const cloud = (beat: number, count: number, gain: number) => {
    for (let i = 0; i < count; i++) {
      const pitch = scale[Math.floor(chance(i * 5 + beat) * scale.length)]!;
      add("wood", beat + (i / count) * 0.42, pitch, gain, chance(i + 3) * 1.4 - 0.7);
    }
  };
  cloud(cue.shrink + 0.1, 24, 0.24);
  cuts.forEach((beat, i) => {
    const left = remaining[i + 1]!.length;
    add("thud", beat, 46 - i, 0.34);
    cloud(beat, Math.min(18, left), 0.24 + i * 0.03);
    add("bass", beat, [D, B, G][Math.floor(i / 3)]!, 0.62);
  });
  // The three that are left, together and then one by one.
  const three = [
    ["bell", pitches.alice!, 0.5, -0.5],
    ["bell", pitches.bob!, 0.5, 0],
    ["thud", 40, 0.6, 0.4],
  ] as const;
  three.forEach(([voice, pitch, gain, pan], i) => {
    add(voice, cue.three + 0.2 + i * 0.5, pitch, gain, pan);
  });
  lifts.forEach((at, i) => {
    add("swell", at - 0.3, [81, 76, 74][i]!, 0.42, 0, 0.7);
  });
  add("wood", lifts[0]! + 1.3, 81, 0.5, -0.5);
  add("wood", lifts[1]! + 1.3, 76, 0.5);
  add("pad", cue.three, 59, 0.24, 0, 7);
  add("pad", cue.three, 66, 0.2, 0, 7);

  // Without the freeze nobody's heart stops, and the tune comes to its end.
  notes.push(...play(without, { gain: 0.86, from: s(cue.whatIf), to: s(cue.product - 0.4) }));
  add("pad", cue.product - 1.6, D + 24, 0.26, 0, 11.6);
  add("pad", cue.product - 1.6, D + 31, 0.24, 0, 11.6);
  add("pad", cue.product - 1.6, D + 40, 0.18, 0, 11.6);

  for (const [i, pitch] of [74, 78, 81, 86].entries()) {
    add("bell", cue.whatIf + 7.25 + i * 0.25, pitch, 0.4, i * 0.3 - 0.45);
  }

  // The website steps through the same events, quietly.
  const steps = [74, 69, 74, 69, 66, 69, 66, 69, 74, 71];
  steps.forEach((pitch, i) => {
    add("wood", cue.product + 0.25 + i * 0.25, pitch, 0.42, (i % 4) * 0.2 - 0.3);
  });
  add("thud", cue.product + 1.9, 44, 0.45);
  for (let i = 0; i < 11; i++) add("bass", cue.product + i, i < 5 ? G : i < 8 ? B : D, 0.55);
  add("bell", cue.product + 3.5, 76, 0.34);
  add("swell", cue.product + 6.6, 74, 0.5, 0, 0.7);
  for (const [i, pitch] of [66, 69, 74, 78].entries()) {
    add("wood", cue.product + 8 + i * 0.25, pitch, 0.6);
  }

  // The name: seven letters, a pause, and the cap.
  [62, 66, 69, 74, 76, 78, 81].forEach((pitch, i) => {
    add("wood", cue.end + 0.4 + i * 0.12, pitch, 0.62, i * 0.2 - 0.6);
  });
  for (const step of [24, 31, 40]) add("pad", cue.end + 0.4, D + step, 0.3, 0, 3.5);
  add("bass", cue.end + 1.1, D, 0.9);
  add("bell", cue.end + 2.4, 78, 0.4);
  add("bell", cue.end + 2.9, 76, 0.36);
  add("thud", cue.end + 4, 38, 1.15);
  add("bell", cue.end + 5, 74, 0.44);
  add("bell", cue.end + 5.25, 81, 0.36);
  add("bass", cue.end + 5, D, 0.8);
  for (const step of [24, 31, 36]) add("pad", cue.end + 5, D + step, 0.24, 0, 2.6);
  [74, 69, 66, 62].forEach((pitch, i) => {
    add("wood", cue.end + 6 + i * 0.5, pitch, 0.4 - i * 0.05);
  });

  return notes.filter(({ at }) => at >= 0 && at < DURATION).sort((x, y) => x.at - y.at);
}
