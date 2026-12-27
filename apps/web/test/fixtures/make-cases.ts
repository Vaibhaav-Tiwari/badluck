// Writes case files for trying the site by hand: node test/fixtures/make-cases.ts <directory>
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePlan, run } from "badluck";
import { allFaults, quorum } from "./quorum.ts";

const directory = process.argv[2]!;
const save = async (name: string, plan = allFaults) => {
  const trace = await run(quorum, plan);
  writeFileSync(join(directory, name), JSON.stringify(trace));
  console.log(name, trace.events.length, "events", trace.hash);
};
await save("five-nodes.json");
const op = makePlan(quorum, 3).ops[0]!;
const many = (length: number) =>
  Array.from({ length }, (_, i) => ({ ...op, id: `op${i}`, at: (i * 800) / length }));
await save("medium.json", { ...allFaults, ops: many(100) });
await save("large.json", { ...allFaults, ops: many(400) });
