import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BEAT } from "../src/config.ts";
import { frameAt, openStudio } from "./studio.ts";

/**
 * `pnpm hero`: cuts the film down to the loop at the top of the README, `docs/hero.gif`, and the
 * still that readers get who prefer less motion. Needs ffmpeg on the PATH.
 */

/** What is left of the story, in beats of the film. The words come with it. */
const cuts = [
  [21.4, 25.4], // Alice adds a boat. Bob adds a bird.
  [25.5, 30.2], // One server falls asleep.
  [38.5, 42.3], // Time's up. The next one gets it.
  [43, 47], // It still thinks it has the key.
  [51.75, 60.6], // Bob's bird goes on. The old copy goes over it.
  [61.4, 67.35], // Bob is told: saved. The bird is gone.
] as const;
const STILL = 66;
const FPS = 12.5;
const WIDTH = 800;

const docs = fileURLToPath(new URL("../../docs/", import.meta.url));
const times = cuts.flatMap(([from, to]) =>
  Array.from({ length: Math.round((to - from) * BEAT * FPS) }, (_, i) => from * BEAT + i / FPS),
);
const frames = await mkdtemp(join(tmpdir(), "badluck-hero-"));
const studio = await openStudio();
try {
  const page = await studio.page();
  for (const [i, t] of times.entries()) {
    await writeFile(join(frames, `${String(i).padStart(4, "0")}.png`), await frameAt(page, t));
  }
  await writeFile(join(frames, "still.png"), await frameAt(page, STILL * BEAT));
  await mkdir(docs, { recursive: true });
  const scale = `scale=${WIDTH}:-1:flags=lanczos`;
  // One palette for all of it, and flat colours stay flat.
  const palette = "split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none";
  await ffmpeg(
    ...["-framerate", String(FPS), "-i", join(frames, "%04d.png")],
    ...["-vf", `${scale},${palette}:diff_mode=rectangle`, "-loop", "0", `${docs}hero.gif`],
  );
  await ffmpeg("-i", join(frames, "still.png"), "-vf", scale, `${docs}hero-still.png`);
} finally {
  await studio.close();
  await rm(frames, { recursive: true });
}
for (const name of ["hero.gif", "hero-still.png"]) {
  console.log(`docs/${name}: ${((await stat(docs + name)).size / 1e6).toFixed(2)} MB`);
}
console.log(`${times.length} frames, ${times.length / FPS} seconds`);

function ffmpeg(...args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg ended with ${code}`)),
    );
  });
}
