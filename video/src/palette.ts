/**
 * The five papers are those of the website's museum rooms, printed richer. `bad` is the site's
 * alarm colour: it belongs to misfortune alone, and nothing red is on screen before the first.
 */
export const ink = "#15232b";
export const cream = "#fff6e0";
export const bad = "#d6182d";

export const marigold = "#f7b81f";
export const sky = "#76c0f0";
export const dusk = "#83aef0";
export const violet = "#bd9ff6";
export const lime = "#cfdf4c";
export const green = "#5fcf9f";

/** What people add keeps the colour of who added it. */
export const people: Record<string, string> = { alice: "#2340bf", bob: "#0a6b4b" };

export type Rgb = [number, number, number];

export function rgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

const toLinear = (c: number) => (c <= 10.31475 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const toByte = (c: number) => {
  const x = Math.min(1, Math.max(0, c));
  return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
};

function toLab(hex: string): Rgb {
  const [r, g, b] = rgb(hex).map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Mixes in Oklab, so that two bright papers do not meet in a grey one. */
export function mix(from: string, to: string, share: number): string {
  if (share <= 0) return from;
  if (share >= 1) return to;
  const a = toLab(from);
  const b = toLab(to);
  const [L, A, B] = a.map((x, i) => x + (b[i]! - x) * share) as Rgb;
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const out = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return `#${out.map((c) => toByte(c).toString(16).padStart(2, "0")).join("")}`;
}

/** The floor of a room: the same paper, one ink darker. */
export const shade = (paper: string, amount = 0.13) => mix(paper, ink, amount);

export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map(toLinear) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}
