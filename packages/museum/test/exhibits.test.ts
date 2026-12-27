import { readdirSync } from "node:fs";
import { makePlan, replay, run, type ShrinkStep, shrink } from "badluck";
import { describe, expect, test } from "vitest";
import { exhibits } from "../src/index.ts";

const SLOW = 60_000; // ms, for tests with many runs

test("every directory is an exhibit, and slugs match directories", () => {
  const directories = readdirSync(new URL("../src/exhibits", import.meta.url)).sort();
  expect(exhibits.map((exhibit) => exhibit.slug).sort()).toEqual(directories);
});

describe.each(exhibits)("$slug", (exhibit) => {
  const { broken, fixed, plan, violation, budget, odds } = exhibit;

  test("the pinned plan breaks the broken version as described, and not the fixed one", async () => {
    const trace = await run(broken, plan);
    expect(trace.violation).toMatchObject(violation);
    expect(trace.stats.unusedFaults).toEqual([]);
    await replay(broken, trace);

    const good = await run(fixed, plan);
    expect(good.violation).toBe(null);
    if (fixed.model !== undefined) expect(good.stats.linearizability).toBe("ok");
  });

  test("every fault and operation of the pinned plan is needed", async () => {
    for (const { id } of [...plan.faults, ...plan.ops]) {
      const without = <T extends { id: string }>(list: T[]) => list.filter((x) => x.id !== id);
      const smaller = { ...plan, faults: without(plan.faults), ops: without(plan.ops) };
      expect((await run(broken, smaller)).violation, `without ${id}`).toBe(null);
    }
  });

  test("the shrinker cannot make the pinned plan smaller", async () => {
    let last: ShrinkStep | undefined;
    for await (const step of shrink(broken, await run(broken, plan))) last = step;
    expect(last).toMatchObject({ phase: "done", oneMinimal: true, trace: { violation } });
    expect(last?.trace.plan.faults).toHaveLength(plan.faults.length);
    expect(last?.trace.plan.ops).toHaveLength(plan.ops.length);
  });

  test(
    `random plans break the broken version within ${budget.broken} runs`,
    async () => {
      for (let seed = 0; seed < budget.broken; seed++) {
        const found = (await run(broken, makePlan(broken, seed))).violation;
        if (found?.kind === violation.kind && found.name === violation.name) return;
      }
      expect.unreachable("no such violation found");
    },
    SLOW,
  );

  test(
    `the fixed version survives ${budget.fixed} random plans`,
    async () => {
      expect(budget.fixed).toBeGreaterThanOrEqual(budget.broken);
      for (let seed = 0; seed < budget.fixed; seed++) {
        const { violation, stats } = await run(fixed, makePlan(fixed, seed));
        expect(violation, `seed ${seed}`).toBe(null);
        if (fixed.model !== undefined) expect(stats.linearizability, `seed ${seed}`).toBe("ok");
      }
    },
    SLOW,
  );

  test("comes with everything the website shows", () => {
    const words = exhibit.story.join(" ").split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(150);
    expect(words).toBeLessThanOrEqual(250);
    expect(exhibit.lookAt.length).toBeGreaterThanOrEqual(3);
    expect(exhibit.simplifications.length).toBeGreaterThan(0);
    expect(exhibit.year).toBeGreaterThanOrEqual(1978);
    expect(odds.failures).toBeGreaterThan(0);
    expect(odds.runs).toBeGreaterThanOrEqual(budget.broken);
    expect(exhibit.sources.length).toBeGreaterThan(0);
    for (const { url } of exhibit.sources) expect(url).toMatch(/^https:\/\//);
  });
});
