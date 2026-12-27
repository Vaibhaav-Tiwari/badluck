// Compares guided with pure random search on every exhibit of the museum:
//   node packages/cli/scripts/search-benchmark.ts [--trials 30] [--max-runs 10000] [--out file]
// Each trial is one search from its own seed until the exhibit's violation or the limit. Results,
// including every single trial, are written as JSON. Counts of runs are the same on every machine;
// seconds are not.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { exhibits } from "@badluck/museum";
import { type AnyScenario, type Progress, search } from "badluck";

const { values } = parseArgs({
  options: {
    trials: { type: "string", default: "30" },
    "max-runs": { type: "string", default: "10000" },
    out: {
      type: "string",
      default: fileURLToPath(new URL("../benchmarks/search.json", import.meta.url)),
    },
  },
});
const trials = Number(values.trials);
const maxRuns = Number(values["max-runs"]);
if (!(trials > 0 && maxRuns > 0)) throw new Error("--trials and --max-runs must be positive");

interface Trial {
  seed: number;
  runs: number;
  /** `false` if the limit came first. */
  found: boolean;
  /** Set if what was found is not the violation that the exhibit is about. */
  other?: string;
}

async function measure(
  scenario: AnyScenario,
  expected: { kind: string; name: string },
  strategy: "guided" | "random",
) {
  const results: Trial[] = [];
  const started = performance.now();
  for (let i = 0; i < trials; i++) {
    const seed = 1 + i * 1_000_000;
    let last: Progress | undefined;
    for await (last of search(scenario, { seed, maxRuns, strategy }));
    const trial: Trial = { seed, runs: last!.runs, found: last!.status === "found" };
    if (last!.status === "found") {
      const { kind, name } = last!.trace.violation!;
      if (kind !== expected.kind || name !== expected.name) trial.other = `${kind} ${name}`;
    }
    results.push(trial);
  }
  const seconds = Math.round((performance.now() - started) / 10) / 100;
  const runs = results.map((trial) => trial.runs).sort((a, b) => a - b);
  const total = runs.reduce((a, b) => a + b, 0);
  const found = results.filter((trial) => trial.found).length;
  const middle = (runs[Math.floor((trials - 1) / 2)]! + runs[Math.ceil((trials - 1) / 2)]!) / 2;
  return {
    found,
    /** `null` if it is beyond the limit. */
    medianRuns: found > trials / 2 ? middle : null,
    /** All runs made divided by the violations found: also fair if some trials hit the limit. */
    runsPerViolation: found === 0 ? null : Math.round((total / found) * 10) / 10,
    seconds,
    trials: results,
  };
}

const results: Record<string, unknown> = {};
const table: Record<string, Record<string, string | number | null>> = {};
for (const { slug, broken, violation } of exhibits) {
  const random = await measure(broken, violation, "random");
  const guided = await measure(broken, violation, "guided");
  results[slug] = { random, guided };
  table[slug] = {
    "random: found": `${random.found}/${trials}`,
    "guided: found": `${guided.found}/${trials}`,
    "random: median runs": random.medianRuns,
    "guided: median runs": guided.medianRuns,
    "random: runs per violation": random.runsPerViolation,
    "guided: runs per violation": guided.runsPerViolation,
  };
  console.log(`${slug}: done in ${(random.seconds + guided.seconds).toFixed(1)} s`);
}
console.table(table);
writeFileSync(values.out, `${JSON.stringify({ trials, maxRuns, results }, null, 1)}\n`);
console.log(`Written to ${values.out}`);
