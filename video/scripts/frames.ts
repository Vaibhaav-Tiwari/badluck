import { mkdir, writeFile } from "node:fs/promises";
import { BEAT } from "../src/config.ts";
import { frameAt, openStudio, out } from "./studio.ts";

/** `pnpm frames 12 23.5 40`: single frames at these beats, as `out/frames/<beat>.png`. */
const beats = process.argv.slice(2).map(Number);
await mkdir(`${out}/frames`, { recursive: true });
const studio = await openStudio();
const page = await studio.page();
for (const beat of beats) {
  const name = String(beat.toFixed(2)).padStart(6, "0");
  await writeFile(`${out}/frames/${name}.png`, await frameAt(page, beat * BEAT));
}
await studio.close();
