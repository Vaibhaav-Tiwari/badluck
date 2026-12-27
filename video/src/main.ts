import archivo from "@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2?url";
import besley from "@fontsource-variable/besley/files/besley-latin-wght-normal.woff2?url";
import { FPS, HEIGHT, WIDTH } from "./config.ts";
import { DURATION, draw, screens } from "./film.ts";

declare global {
  interface Window {
    /** For `scripts/render.ts`: draws the frame at `t` seconds and returns it as a PNG. */
    frame?: (t: number) => string;
  }
}

const canvas = document.querySelector("canvas")!;
canvas.width = WIDTH;
canvas.height = HEIGHT;
const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true })!;

for (const face of [
  new FontFace("Besley", `url(${besley})`, { weight: "400 900" }),
  new FontFace("Archivo", `url(${archivo})`, { weight: "100 900", stretch: "62% 125%" }),
]) {
  document.fonts.add(await face.load());
}

const captured = Object.entries(
  import.meta.glob<string>("../out/screens/*.png", {
    query: "?url",
    import: "default",
    eager: true,
  }),
);
for (const [path, url] of captured.sort(([a], [b]) => a.localeCompare(b))) {
  const image = new Image();
  image.src = url;
  await image.decode();
  if (path.includes("/1-")) screens.steps.push(image);
  else screens.change = image;
}

window.frame = (t) => {
  draw(ctx, t);
  return canvas.toDataURL("image/png");
};

// For people: play it, with the sound if it has been made, or drag through it.
const audio = new Audio("/out/score.wav");
const slider = document.querySelector<HTMLInputElement>("input")!;
slider.max = String(DURATION);
slider.step = String(1 / FPS);
slider.addEventListener("input", () => {
  audio.currentTime = Number(slider.value);
  draw(ctx, Number(slider.value));
});
canvas.addEventListener("click", () => (audio.paused ? audio.play() : audio.pause()));
function follow() {
  if (!audio.paused) {
    slider.value = String(audio.currentTime);
    draw(ctx, audio.currentTime);
  }
  requestAnimationFrame(follow);
}
draw(ctx, 0);
follow();
