import { exhibits } from "@badluck/museum";
import { type Fault, type Plan, run, search, shrink, type Trace, whatIf } from "badluck";

/**
 * Everything the film shows happens here, each time it is played or rendered: a search that fails
 * on its 13th run, that run, how it shrinks, and the same run without the one freeze.
 *
 * The search is a real one. Its seed was picked among the first 24 because its failure is easy to
 * follow, and because of the 13.
 */
const SEED = 3;

/** One piece of a plan. The film drops them as the shrinker does. */
export interface Part {
  id: string;
  kind: "op" | "delay" | "pause";
  item: string | null;
  client: string | null;
}

const found = exhibits.find(({ slug }) => slug === "lock-without-fencing");
if (found === undefined) throw new Error("the museum has no lock-without-fencing");
const { broken } = found;

const plans: Plan[] = [];
let failure: Trace | null = null;
for await (const progress of search(broken, { seed: SEED })) {
  if (progress.status === "searching") plans.push(progress.plan);
  if (progress.status === "found") failure = progress.trace;
}
if (failure === null) throw new Error("the search found nothing");

/** The run the film is about, the last of the search. */
export const unlucky: Trace = failure;

/** All runs of the search in order. The last one is `unlucky`. */
export const attempts: Trace[] = [
  ...(await Promise.all(plans.map((plan) => run(broken, plan)))),
  unlucky,
];

/** What is left of the plan after each step of the shrinker that removed something. */
export const remaining: Part[][] = [];
let last: Plan = unlucky.plan;
export let everyPartNeeded = false;
for await (const step of shrink(broken, unlucky)) {
  const parts = partsOf(step.trace.plan);
  const before = remaining.at(-1);
  if (step.phase !== "freeze" && before === undefined) throw new Error("nothing was frozen");
  if (before === undefined || parts.length < before.length) remaining.push(parts);
  last = step.trace.plan;
  if (step.phase === "done") everyPartNeeded = step.oneMinimal;
}
export const smallest: Plan = last;

const freeze = unlucky.plan.faults.find(
  (fault) => fault.kind === "pause" && !unlucky.stats.unusedFaults.includes(fault.id),
);
if (freeze === undefined) throw new Error("nobody froze");

/** The same run, had that worker not frozen. */
export const lucky: Trace = await whatIf(broken, unlucky, {
  kind: "remove-fault",
  id: freeze.id,
});

function partsOf(plan: Plan): Part[] {
  return [
    ...plan.ops.map((op) => ({
      id: op.id,
      kind: "op" as const,
      item: (op.input as { item: string }).item,
      client: op.client,
    })),
    ...plan.faults.map(({ id, kind }: Fault) => {
      if (kind !== "delay" && kind !== "pause") throw new Error(`the film has no ${kind}`);
      return { id, kind, item: null, client: null };
    }),
  ];
}

// The words in the film rest on these.
if (attempts.length !== 13) throw new Error(`run ${attempts.length} failed, not run 13`);
if (attempts.slice(0, -1).some((trace) => trace.violation !== null)) {
  throw new Error("an earlier run failed too");
}
if (lucky.violation !== null) throw new Error("it breaks without the freeze as well");
if (remaining.at(-1)?.length !== 3 || !everyPartNeeded) throw new Error("not three parts");
