import {
  bad,
  contrast,
  cream,
  dusk,
  green,
  ink,
  lime,
  marigold,
  people,
  type Rgb,
  rgb,
  shade,
  sky,
  violet,
} from "../src/palette.ts";

/**
 * Checks the colours the film relies on. Large words need 3:1 (WCAG); we ask for 4.5:1. Misfortune
 * must stand out from every ground for people who see red and green alike, so it is compared in
 * the colours they see: the matrices are those of Machado, Oliveira and Fernandes, 2009.
 */
const eyes: Record<string, number[][]> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

const linear = (c: number) => (c <= 10.31475 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const byte = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
};
function seen(hex: string, matrix: number[][]): string {
  const color = rgb(hex).map(linear) as Rgb;
  const out = matrix.map((row) => byte(row.reduce((sum, m, i) => sum + m * color[i]!, 0)));
  return `#${out.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

const grounds = { marigold, sky, dusk, violet, lime, green };
let failed = false;
function check(what: string, a: string, b: string, least: number) {
  const ratio = contrast(a, b);
  if (ratio < least) failed = true;
  console.log(`${ratio >= least ? "ok  " : "FAIL"} ${ratio.toFixed(2).padStart(5)}  ${what}`);
}

for (const [name, ground] of Object.entries(grounds)) {
  check(`words on the floor of ${name}`, ink, shade(ground), 4.5);
  check(`bad luck on ${name}`, bad, ground, 1.8);
  for (const [kind, matrix] of Object.entries(eyes)) {
    check(`bad luck on ${name}, ${kind}`, seen(bad, matrix), seen(ground, matrix), 1.8);
  }
}
check("words on bad luck", cream, bad, 4.5);
check("actors on bad luck", ink, bad, 3);
for (const [name, color] of Object.entries(people)) check(`${name} on the page`, color, cream, 4.5);
for (const [kind, matrix] of Object.entries(eyes)) {
  // On the page the two are also different shapes; this is about telling them apart at a glance.
  check(`bad luck next to ink, ${kind}`, seen(bad, matrix), seen(ink, matrix), 1.5);
}
if (failed) process.exitCode = 1;
