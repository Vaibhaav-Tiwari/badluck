import { makePlan, run } from "badluck";
import { stress } from "../../../packages/core/test/stress-scenario.ts";

/** Hashes of random runs of a scenario that touches everything the engine does. */
export async function hashes(count: number): Promise<string[]> {
  const all: string[] = [];
  for (let seed = 0; seed < count; seed++) {
    const first = await run(stress, makePlan(stress, seed));
    const messages = first.events.flatMap((e) => (e.kind === "send" ? e.key : []));
    const second = await run(stress, makePlan(stress, seed, { messages }));
    all.push(first.hash, second.hash);
  }
  return all;
}
