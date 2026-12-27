import { expect, test, vi } from "vitest";
import { hashTrace } from "../src/hash.ts";
import { run } from "../src/index.ts";
import { type AnyEnv, plan, sim } from "./helpers.ts";

const logging = (text: string) => sim({ nodes: { a: (env: AnyEnv) => env.log(text) } });

test("the hash is only computed when somebody looks, but behaves like data", async () => {
  const stringify = vi.spyOn(JSON, "stringify");
  const trace = await run(logging("x"), plan());
  const serialized = () =>
    stringify.mock.calls.filter(([value]) => trace.events.includes(value)).length;
  expect(serialized()).toBe(0);
  const { hash } = trace;
  expect(serialized()).toBe(trace.events.length);
  stringify.mockRestore();
  expect(hash).toMatch(/^[0-9a-f]{16}$/);
  expect(JSON.parse(JSON.stringify(trace)).hash).toBe(hash);
  expect(structuredClone(trace).hash).toBe(hash);
  expect({ ...trace }.hash).toBe(hash);
});

test("the hash depends on behaviour, not on the plan", async () => {
  const { hash } = await run(logging("x"), plan());
  expect((await run(logging("y"), plan())).hash).not.toBe(hash);
  const unused = { id: "f", kind: "drop" as const, message: "a>a#x#0" };
  expect((await run(logging("x"), plan({ faults: [unused] }))).hash).toBe(hash);
});

test("a known hash, so that a change of format or algorithm cannot go unnoticed", async () => {
  expect((await run(logging("x"), plan())).hash).toMatchInlineSnapshot(`"d32311257240b892"`);
});

test("the wording of an engine's own errors does not matter, their class does", async () => {
  const throwing = (error: Error) =>
    sim({
      nodes: {
        a: () => {
          throw error;
        },
      },
    });
  const { hash } = await run(throwing(new TypeError("x is not a function")), plan());
  expect((await run(throwing(new TypeError("x is undefined")), plan())).hash).toBe(hash);
  expect((await run(throwing(new RangeError("x")), plan())).hash).not.toBe(hash);
});

test("the hash covers the events, the history and the violation, each on its own", async () => {
  const scenario = sim({ nodes: { a: () => {} }, eventually: { fine: () => "not fine" } });
  const ops = [{ id: "op1", client: "c", at: 1, input: null }];
  const { events, history, violation, hash } = await run(scenario, plan({ ops }));
  expect(hashTrace(events, history, violation)).toBe(hash);
  expect(hashTrace(events.slice(1), history, violation)).not.toBe(hash);
  expect(hashTrace(events, [], violation)).not.toBe(hash);
  expect(hashTrace(events, history, null)).not.toBe(hash);
});
