import type { Exhibit } from "@badluck/museum";
import { run, type Trace } from "badluck";
import { HarnessError } from "./pool.ts";

/**
 * Runs the pinned plan against both versions of an exhibit. Returns how the broken one failed, or
 * throws if the two do not behave as the exhibit says.
 */
export async function demonstrate(
  exhibit: Pick<Exhibit, "slug" | "broken" | "fixed" | "plan" | "violation">,
): Promise<Trace> {
  const { slug, plan, violation } = exhibit;
  const broken = await run(exhibit.broken, plan);
  if (broken.violation?.kind !== violation.kind || broken.violation.name !== violation.name) {
    throw new HarnessError(`the exhibit "${slug}" does not fail as described`, null);
  }
  const fixed = await run(exhibit.fixed, plan);
  if (fixed.violation !== null) {
    throw new HarnessError(`the fixed version of "${slug}" fails as well`, null);
  }
  if (fixed.stats.linearizability === "unknown") {
    throw new HarnessError(`nobody can tell whether the fixed version of "${slug}" fails`, null);
  }
  return broken;
}
