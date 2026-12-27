import { readdirSync } from "node:fs";
import { makePlan, run } from "badluck";
import { describe, expect, test } from "vitest";
import { exhibits } from "../src/index.ts";

test("every directory is an exhibit, and slugs match directories", () => {
  const directories = readdirSync(new URL("../src/exhibits", import.meta.url)).sort();
  expect(exhibits.map((exhibit) => exhibit.slug).sort()).toEqual(directories);
});

describe.each(exhibits)("$slug", ({ broken, fixed, plan, violation, budget, sources }) => {
  test("the pinned plan breaks the broken version as described, and not the fixed one", async () => {
    const trace = await run(broken, plan);
    expect(trace.violation).toMatchObject(violation);
    expect(trace.stats.unusedFaults).toEqual([]);
    expect((await run(fixed, plan)).violation).toBe(null);
  });

  test("every fault and operation of the pinned plan is needed", async () => {
    for (const { id } of [...plan.faults, ...plan.ops]) {
      const without = <T extends { id: string }>(list: T[]) => list.filter((x) => x.id !== id);
      const smaller = { ...plan, faults: without(plan.faults), ops: without(plan.ops) };
      expect((await run(broken, smaller)).violation, `without ${id}`).toBe(null);
    }
  });

  test(`random plans break the broken version within ${budget.broken} runs`, async () => {
    for (let seed = 0; seed < budget.broken; seed++) {
      const trace = await run(broken, makePlan(broken, seed));
      if (trace.violation !== null) {
        expect(trace.violation).toMatchObject(violation);
        return;
      }
    }
    expect.unreachable("no violation found");
  });

  test(`the fixed version survives ${budget.fixed} random plans`, async () => {
    for (let seed = 0; seed < budget.fixed; seed++) {
      const { violation } = await run(fixed, makePlan(fixed, seed));
      expect(violation, `seed ${seed}`).toBe(null);
    }
  });

  test("has a source", () => {
    expect(sources.length).toBeGreaterThan(0);
    for (const { url } of sources) expect(url).toMatch(/^https:\/\//);
  });
});
