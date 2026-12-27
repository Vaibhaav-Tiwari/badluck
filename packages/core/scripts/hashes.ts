// Prints one line per seed. Any two JavaScript engines must print exactly the same lines.
import { makePlan, run } from "../src/index.ts";
import { stress } from "../test/stress-scenario.ts";

const count = Number(process.argv[2] ?? 50);
for (let seed = 0; seed < count; seed++) {
  const first = await run(stress, makePlan(stress, seed));
  const messages = first.events.flatMap((e) => (e.kind === "send" ? e.key : []));
  const second = await run(stress, makePlan(stress, seed, { messages }));
  console.log(seed, first.hash, second.hash, second.events.length);
}
