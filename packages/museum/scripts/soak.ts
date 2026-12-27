// Runs many random plans against every exhibit. Slow: see the README for the time it takes.
//
//   pnpm soak [--runs 20000] [--write] [slug...]
//
// Fails if a fixed version is broken by any plan, or if the `odds` in an exhibit are not what
// comes out. `--write` updates them instead.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { makePlan, run } from "badluck";
import { exhibits } from "../src/index.ts";

const { values, positionals } = parseArgs({
  options: { runs: { type: "string", default: "20000" }, write: { type: "boolean" } },
  allowPositionals: true,
});
const runs = Number(values.runs);
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");
for (const slug of positionals) {
  if (!exhibits.some((exhibit) => exhibit.slug === slug)) throw new Error(`no exhibit "${slug}"`);
}

let failed = false;
console.log("| Exhibit | First failing seed | Broken fails | Other violations | Fixed fails |");
console.log("| --- | ---: | ---: | ---: | ---: |");
for (const { slug, broken, fixed, violation, odds } of exhibits) {
  if (positionals.length > 0 && !positionals.includes(slug)) continue;
  let first: number | null = null;
  let failures = 0;
  let others = 0;
  let bad = 0;
  for (let seed = 0; seed < runs; seed++) {
    const found = (await run(broken, makePlan(broken, seed))).violation;
    if (found?.kind === violation.kind && found.name === violation.name) {
      failures++;
      first ??= seed;
    } else if (found !== null) others++;

    const good = await run(fixed, makePlan(fixed, seed));
    const undecided = fixed.model !== undefined && good.stats.linearizability !== "ok";
    if (good.violation !== null || undecided) {
      bad++;
      console.error(`${slug}, fixed, seed ${seed}: ${good.violation?.message ?? "undecided"}`);
    }
  }
  console.log(
    `| ${slug} | ${first ?? "none"} | ${failures} of ${runs} | ${others} | ${bad} of ${runs} |`,
  );
  if (bad > 0) failed = true;

  if (values.write) {
    const file = new URL(`../src/exhibits/${slug}/index.ts`, import.meta.url);
    const text = readFileSync(file, "utf8");
    const line = `odds: { failures: ${failures}, runs: ${runs} }`;
    writeFileSync(file, text.replace(/odds: \{.*\}/, line));
  } else if (runs === odds.runs && failures !== odds.failures) {
    console.error(`${slug}: the exhibit says ${odds.failures} failures`);
    failed = true;
  }
}
process.exitCode = failed ? 1 : 0;
