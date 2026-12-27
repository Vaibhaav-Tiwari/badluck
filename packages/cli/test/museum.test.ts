import { exhibits } from "@badluck/museum";
import type { AnyScenario } from "badluck";
import { describe, expect, test } from "vitest";
import { demonstrate } from "../src/museum.ts";

const good = exhibits.find(({ slug }) => slug === "wal-ack-before-fsync")!;

describe("an exhibit is only shown if", () => {
  test("it behaves as it says", async () => {
    expect((await demonstrate(good)).violation).toMatchObject(good.violation);
  });
  test("the fixed version holds", async () => {
    await expect(demonstrate({ ...good, fixed: good.broken })).rejects.toThrow(
      'the fixed version of "wal-ack-before-fsync" fails as well',
    );
  });
  test("the checker could judge the fixed version", async () => {
    const inputs = [...Array(12).keys(), "read"];
    const ops = inputs.map((input) => ({ id: `op${input}`, client: "c", at: 0, input }));
    const hard: AnyScenario = {
      name: "hard",
      nodes: {},
      faults: {},
      duration: 100,
      workload: () => ops,
      client: async (env, { input }) => (input === "read" ? ["never"] : env.sleep(1e6)),
    };
    const model: AnyScenario["model"] = {
      initial: () => [],
      step: (s, i) => i !== "read" && { state: [...(s as []), i] },
    };
    const broken = { ...hard, eventually: { fine: () => "not fine" } };
    const plan = { ...good.plan, ops, faults: [] };
    const violation = { kind: "eventually", name: "fine" } as const;
    await expect(
      demonstrate({ slug: "hard", broken, fixed: { ...hard, model }, plan, violation }),
    ).rejects.toThrow('nobody can tell whether the fixed version of "hard" fails');
  });
  test("the broken version fails for the stated reason", async () => {
    const violation = { ...good.violation, name: "another" };
    await expect(demonstrate({ ...good, violation })).rejects.toThrow("does not fail as described");
  });
});
