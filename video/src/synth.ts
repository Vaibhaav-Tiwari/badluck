import { chance } from "./ease.ts";
import type { Note } from "./score.ts";

export const RATE = 48_000;
const TAU = Math.PI * 2;
const hertz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);

/** One sample of a note, `t` seconds after it starts. */
type Sound = (t: number, note: Note, noise: () => number) => number;

/** How long each voice rings, in seconds. */
const tails = {
  wood: 1.1,
  bell: 2.6,
  bass: 0.9,
  tick: 0.09,
  thud: 1.3,
  pad: 1.2,
  paper: 0.3,
  swell: 0.05,
};

const sounds: Record<Note["voice"], Sound> = {
  // Struck bars: a tone, and overtones that are not in tune with it and die first.
  wood(t, { pitch }) {
    const w = TAU * hertz(pitch) * t;
    const soft = Math.min(1, t / 0.002);
    return (
      soft *
      (Math.sin(w) * Math.exp(-5.2 * t) * 0.8 +
        Math.sin(w * 3.98) * Math.exp(-17 * t) * 0.24 +
        Math.sin(w * 9.7) * Math.exp(-48 * t) * 0.09)
    );
  },
  bell(t, { pitch }) {
    const w = TAU * hertz(pitch) * t;
    const shake = Math.sin(w * 2.0012) * 0.9 * Math.exp(-3.2 * t);
    return (
      Math.min(1, t / 0.003) *
      (Math.sin(w + shake) * Math.exp(-2.1 * t) * 0.6 +
        Math.sin(w * 2.997) * Math.exp(-5 * t) * 0.12)
    );
  },
  bass(t, { pitch }) {
    const w = TAU * hertz(pitch) * t;
    const body = Math.sin(w) + 0.42 * Math.sin(2 * w) + 0.16 * Math.sin(3 * w) * Math.exp(-7 * t);
    return Math.min(1, t / 0.006) * Math.exp(-4.4 * t) * body * 0.72;
  },
  tick(t, { pitch }, noise) {
    return (Math.sin(TAU * hertz(pitch + 12) * t) * 0.5 + noise() * 0.3) * Math.exp(-75 * t);
  },
  // Something heavy lands: a tone that falls as it fades.
  thud(t, { pitch }, noise) {
    const low = hertz(pitch) * 0.8;
    const phase = TAU * (low * t + (low * 1.7 * (1 - Math.exp(-22 * t))) / 22);
    const body = Math.sin(phase) * Math.exp(-4.6 * t);
    return Math.tanh(body * 1.7) * 0.8 + noise() * Math.exp(-65 * t) * 0.2;
  },
  pad(t, { pitch, length }) {
    const f = hertz(pitch);
    const rise = Math.min(1, t / 0.45);
    const fall = Math.min(1, Math.max(0, (length + 1.1 - t) / 1.1));
    let sum = 0;
    for (const detune of [-0.0035, 0.0028]) {
      const w = TAU * f * (1 + detune) * t;
      sum += Math.sin(w) + Math.sin(2 * w) * 0.22 + Math.sin(3 * w) * 0.1;
    }
    return sum * 0.2 * rise * rise * fall * fall;
  },
  paper(t, _note, noise) {
    return noise() * Math.exp(-26 * t) * 0.42 * Math.min(1, t / 0.002);
  },
  swell(t, { pitch, length }) {
    const x = t / length;
    if (x >= 1) return 0;
    const w = TAU * hertz(pitch) * t;
    return (Math.sin(w) + Math.sin(w * 3.98) * 0.16) * x ** 3 * Math.min(1, (1 - x) * 18);
  },
};

/** Which voices go into the room, and how much. */
const wet = {
  wood: 0.3,
  bell: 0.46,
  bass: 0.05,
  tick: 0.18,
  thud: 0.2,
  pad: 0.4,
  paper: 0.25,
  swell: 0.4,
};

/** Plays the notes into two channels. Same notes, same samples. */
export function synthesize(notes: readonly Note[], seconds: number): [Float32Array, Float32Array] {
  const size = Math.round(seconds * RATE);
  const dry = [new Float32Array(size), new Float32Array(size)] as const;
  const send = [new Float32Array(size), new Float32Array(size)] as const;
  notes.forEach((note, n) => {
    const sound = sounds[note.voice];
    const start = Math.round(note.at * RATE);
    const length = Math.round((tails[note.voice] + note.length) * RATE);
    let seed = Math.floor(chance(n) * 2 ** 31) | 1;
    let low = 0;
    const noise = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      low += (seed / 2 ** 31 - low) * 0.34;
      return low;
    };
    const angle = ((note.pan * 0.8 + 1) * Math.PI) / 4;
    const [left, right] = [Math.cos(angle), Math.sin(angle)];
    const share = wet[note.voice];
    for (let i = 0; i < length && start + i < size; i++) {
      const fade = Math.min(1, (length - i) / 400);
      const x = sound(i / RATE, note, noise) * note.gain * fade * 0.3;
      dry[0][start + i]! += x * left;
      dry[1][start + i]! += x * right;
      send[0][start + i]! += x * left * share;
      send[1][start + i]! += x * right * share;
    }
  });
  const out = dry.map((channel, side) => {
    const room = reverb(send[side as 0 | 1], side * 23);
    return channel.map((x, i) => Math.tanh((x + room[i]!) * 1.25));
  }) as [Float32Array, Float32Array];
  // The end of the film is the end of the sound.
  const fade = Math.round(0.35 * RATE);
  for (const channel of out) {
    for (let i = 0; i < fade; i++) channel[size - 1 - i]! *= i / fade;
  }
  return out;
}

/** Schroeder's room, as tuned in Freeverb: eight combs side by side, four allpasses in a row. */
function reverb(input: Float32Array, spread: number): Float32Array {
  const scale = RATE / 44_100;
  const out = new Float32Array(input.length);
  for (const delay of [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617]) {
    const line = new Float32Array(Math.round((delay + spread) * scale));
    let at = 0;
    let damped = 0;
    for (let i = 0; i < input.length; i++) {
      const y = line[at]!;
      damped = y * 0.68 + damped * 0.32;
      line[at] = input[i]! + damped * 0.83;
      at = (at + 1) % line.length;
      out[i]! += y * 0.2;
    }
  }
  for (const delay of [556, 441, 341, 225]) {
    const line = new Float32Array(Math.round((delay + spread) * scale));
    let at = 0;
    for (let i = 0; i < out.length; i++) {
      const y = line[at]!;
      const x = out[i]!;
      line[at] = x + y * 0.5;
      out[i] = y - x;
      at = (at + 1) % line.length;
    }
  }
  return out;
}

/** 16 bit stereo. */
export function wav(channels: readonly [Float32Array, Float32Array]): Buffer {
  const size = channels[0].length;
  const data = Buffer.alloc(44 + size * 4);
  data.write("RIFF", 0);
  data.writeUInt32LE(36 + size * 4, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(RATE, 24);
  data.writeUInt32LE(RATE * 4, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(size * 4, 40);
  for (let i = 0; i < size; i++) {
    data.writeInt16LE(Math.round(channels[0][i]! * 32_000), 44 + i * 4);
    data.writeInt16LE(Math.round(channels[1][i]! * 32_000), 46 + i * 4);
  }
  return data;
}
