import { expect, test } from "vitest";
import { copyJson, freezeJson } from "../src/json.ts";

test("a frozen copy shares nothing with the original and cannot be changed", () => {
  const original = { list: [1, { deep: true }] };
  const copy = freezeJson(original, "value") as typeof original;
  original.list.push(2);
  expect(copy).toEqual({ list: [1, { deep: true }] });
  expect(() => copy.list.push(3)).toThrow(TypeError);
});

test("copyJson gives the receiver something it may modify", () => {
  const copy = copyJson(Object.freeze({ a: 1 }), "value") as { a: number };
  copy.a = 2;
  expect(copy).toEqual({ a: 2 });
});

test("behaves like a JSON round trip on what JSON can represent", () => {
  const value = { a: undefined, b: -0, c: [null, "x"], ["__proto__"]: { evil: 1 } };
  const copy = copyJson(value, "value");
  expect(JSON.stringify(copy)).toBe(JSON.stringify(value));
  expect(Object.is((copy as { b: number }).b, 0)).toBe(true);
  expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
});

test.each([
  ["a Map", new Map(), /value\.x is a Map/],
  ["a Date", new Date(0), /value\.x is a Date/],
  ["a function", () => 1, /value\.x is a function/],
  ["NaN", Number.NaN, /value\.x is NaN/],
  ["a bigint", 1n, /value\.x is a bigint/],
])("%s is refused, naming where it is", (_name, x, message) => {
  expect(() => copyJson({ x }, "value")).toThrow(message);
});

test("a cycle is refused rather than overflowing the stack", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  expect(() => copyJson(cycle, "value")).toThrow(/refers to itself/);
});
