import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { FPS } from "../src/config.ts";
import { DURATION } from "../src/film.ts";
import { compose } from "../src/score.ts";
import { synthesize, wav } from "../src/synth.ts";
import { capture } from "./capture.ts";
import { frameAt, openStudio, out } from "./studio.ts";

/**
 * Makes the whole film: captures the website, plays the score, draws every frame and joins them.
 *
 *   pnpm --filter @badluck/film film              the master, out/badluck.mp4
 *   pnpm --filter @badluck/film film --draft      a quick one: 20 frames a second, half the size
 *   ... --sound                                   only the sound, out/score.wav
 *
 * Needs ffmpeg with libx264 on the PATH.
 */
/** Decibels between the score as synthesized and the level of the film. */
const GAIN = 0;

const { values } = parseArgs({
  options: {
    draft: { type: "boolean", default: false },
    sound: { type: "boolean", default: false },
    jobs: { type: "string", default: "3" },
  },
});

await mkdir(out, { recursive: true });
const score = `${out}/score.wav`;
await writeFile(score, wav(synthesize(compose(), DURATION)));
if (!values.sound) await film();

async function film() {
  await capture();
  const fps = values.draft ? 20 : FPS;
  const frames = Math.round(DURATION * fps);
  const jobs = Number(values.jobs);
  const pieces = `${out}/pieces`;
  await rm(pieces, { recursive: true, force: true });
  await mkdir(pieces);
  const studio = await openStudio();
  let done = 0;
  try {
    // Each job draws its own stretch of the film. A frame does not depend on the one before.
    await Promise.all(
      Array.from({ length: jobs }, async (_, job) => {
        const page = await studio.page();
        const first = Math.round((job * frames) / jobs);
        const end = Math.round(((job + 1) * frames) / jobs);
        const encoder = ffmpeg([
          ...["-f", "image2pipe", "-c:v", "png", "-framerate", String(fps), "-i", "-"],
          ...["-c:v", "libx264rgb", "-preset", "ultrafast", "-qp", "0"],
          ...(values.draft ? ["-vf", "scale=960:-2"] : []),
          `${pieces}/${job}.mkv`,
        ]);
        for (let i = first; i < end; i++) {
          const png = await frameAt(page, i / fps);
          if (!encoder.stdin.write(png)) await encoder.drained();
          if (++done % (fps * 5) === 0) console.log(`${done} of ${frames} frames`);
        }
        await encoder.end();
      }),
    );
  } finally {
    await studio.close();
  }
  await writeFile(
    `${pieces}/list.txt`,
    Array.from({ length: jobs }, (_, job) => `file '${job}.mkv'\n`).join(""),
  );
  const target = `${out}/badluck${values.draft ? "-draft" : ""}.mp4`;
  const color =
    "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p";
  await ffmpeg([
    ...["-f", "concat", "-i", `${pieces}/list.txt`, "-i", score],
    ...["-vf", color, "-c:v", "libx264", "-preset", "slow", "-crf", "15", "-profile:v", "high"],
    ...["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"],
    // About -16 LUFS, as measured once for this score: a plain gain, so that nothing pumps.
    ...["-af", `volume=${GAIN}dB,alimiter=limit=0.84:level=0`, "-c:a", "aac", "-b:a", "256k"],
    ...["-map_metadata", "-1", "-movflags", "+faststart", target],
  ]).end();
  await rm(pieces, { recursive: true });
  console.log(target);
}

function ffmpeg(args: string[]) {
  const child = spawn("ffmpeg", ["-v", "error", "-y", ...args], {
    stdio: ["pipe", "inherit", "inherit"],
  });
  const finished = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg ended with ${code}`)),
    );
  });
  return {
    stdin: child.stdin,
    drained: () => new Promise<void>((resolve) => child.stdin.once("drain", resolve)),
    end: () => {
      child.stdin.end();
      return finished;
    },
  };
}
