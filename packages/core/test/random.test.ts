import { expect, test } from "vitest";
import { hash32, Random } from "../src/random.ts";

test("streams are reproducible and differ by label and seed", () => {
  const draw = (seed: number, label: string) => {
    const random = new Random(seed, label);
    return [random.next(), random.next(), random.next()];
  };
  expect(draw(1, "a")).toEqual(draw(1, "a"));
  expect(draw(1, "a")).not.toEqual(draw(1, "b"));
  expect(draw(1, "a")).not.toEqual(draw(2, "a"));
});

test("known values, so that a change of algorithm cannot go unnoticed", () => {
  expect(hash32(0, "")).toMatchInlineSnapshot(`2856213345`);
  expect(hash32(1, "a>b#put#0")).toMatchInlineSnapshot(`2036897016`);
  expect(new Random(1, "n1").next()).toMatchInlineSnapshot(`0.1331523135304451`);
});

test("int covers its whole range, roughly evenly", () => {
  const random = new Random(7, "int");
  const counts = [0, 0, 0, 0];
  for (let i = 0; i < 4000; i++) counts[random.int(0, 3)]!++;
  for (const count of counts) expect(count).toBeGreaterThan(850);
});
