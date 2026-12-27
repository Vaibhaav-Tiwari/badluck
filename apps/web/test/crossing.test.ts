import { expect, test } from "vitest";
import { crossOff } from "../src/model/crossing.ts";
import { allFaults } from "./fixtures/quorum.ts";

test("what leaves the plan is crossed off, what changes is rewritten, what is new is added", () => {
  const first = crossOff([], allFaults);
  expect(first).toHaveLength(allFaults.faults.length + allFaults.ops.length);
  expect(first.every((item) => !item.gone)).toBe(true);

  const [crash, ...others] = allFaults.faults;
  const smaller = {
    ...allFaults,
    ops: allFaults.ops.slice(0, 1),
    faults: [
      { ...crash!, at: 5 } as typeof crash & object,
      ...others.slice(3),
      { id: "new", kind: "drop" as const, message: "a>b#c#0" },
    ],
  };
  const second = crossOff(first, smaller);
  expect(
    second
      .filter((i) => !i.gone)
      .map((i) => i.id)
      .sort(),
  ).toEqual([...smaller.faults, ...smaller.ops].map((x) => x.id).sort());
  expect(second[0]!.text).toContain("at 5 ms");
  expect(second.slice(0, first.length).map((i) => i.id)).toEqual(first.map((i) => i.id));
  // Things can come back, when a step was undone.
  expect(
    crossOff(second, allFaults)
      .filter((i) => i.gone)
      .map((i) => i.id),
  ).toEqual(["new"]);
});
