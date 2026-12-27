import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type AnyScenario, run, type World } from "../src/index.ts";
import { type AnyEnv, logs, plan, sim } from "./helpers.ts";

const names = [
  "Date",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "fetch",
  "performance",
  "crypto",
] as const;
const snapshot = () => ({
  descriptors: names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name)),
  dateNow: Object.getOwnPropertyDescriptor(Date, "now"),
  mathRandom: Object.getOwnPropertyDescriptor(Math, "random"),
  performanceNow: Object.getOwnPropertyDescriptor(performance, "now"),
  uuid: Object.getOwnPropertyDescriptor(crypto, "randomUUID"),
  rejection: process.rawListeners("unhandledRejection"),
});
const original = snapshot();
afterEach(() => expect(snapshot()).toEqual(original));

const node = (fn: (env: AnyEnv) => unknown): AnyScenario =>
  sim({
    nodes: {
      n1: async (env) => {
        await env.sleep(3);
        await fn(env);
      },
    },
  });

describe("escapes", () => {
  test.each<[string, () => unknown, RegExp]>([
    ["Date.now()", () => Date.now(), /env\.now\(\)/],
    ["new Date()", () => new Date(), /env\.now\(\)/],
    ["Date()", () => Date(), /env\.now\(\)/],
    ["performance.now()", () => performance.now(), /env\.monotonic\(\)/],
    ["Math.random()", () => Math.random(), /env\.random\(\)/],
    ["crypto.randomUUID()", () => crypto.randomUUID(), /env\.random\(\)/],
    ["crypto.getRandomValues()", () => crypto.getRandomValues(new Uint8Array(1)), /env\.random/],
    ["process.hrtime.bigint()", () => process.hrtime.bigint(), /env\.monotonic\(\)/],
    ["AbortSignal.timeout()", () => AbortSignal.timeout(1), /env\.setTimer/],
    ["setTimeout()", () => setTimeout(() => {}, 1), /env\.setTimer/],
    ["setInterval()", () => setInterval(() => {}, 1), /env\.setTimer/],
    ["setImmediate()", () => setImmediate(() => {}), /env\.setTimer/],
    ["fetch()", () => fetch("http://localhost"), /env\.send/],
  ])("%s is reported with the node, the time and what to use instead", async (name, fn, hint) => {
    const error = await run(node(fn), plan()).catch((e) => e);
    expect(error).toMatchObject({ name: "BadluckError", code: "escape" });
    expect(error.message).toContain(name);
    expect(error.message).toContain("n1");
    expect(error.message).toContain("3 ms");
    expect(error.message).toMatch(hint);
  });

  test("swallowing the error does not hide the escape", async () => {
    const scenario = node(async (env) => {
      try {
        await null;
        Math.random();
      } catch {
        env.log("carry on");
      }
    });
    await expect(run(scenario, plan())).rejects.toMatchObject({ code: "escape" });
  });

  test("escapes in clients, invariants and tags are caught too", async () => {
    const client = sim({ client: async () => Date.now() });
    const ops = [{ id: "op1", client: "c", at: 0, input: null }];
    await expect(run(client, plan({ ops }))).rejects.toMatchObject({ code: "escape" });
    const invariant = sim({
      nodes: { a: () => {} },
      invariants: { x: () => Math.random() < 2 || "" },
    });
    await expect(run(invariant, plan())).rejects.toMatchObject({ code: "escape" });
    const tag = sim({ nodes: { a: (env) => env.send("a", {}) }, tag: () => `${Math.random()}` });
    await expect(run(tag, plan())).rejects.toMatchObject({ code: "escape" });
  });

  test("resuming after real I/O is caught when the code touches env", async () => {
    // Keep the simulation busy for long enough that the file read finishes during it.
    const scenario = sim({
      duration: 1e9,
      nodes: {
        a: async (env) => {
          await readFile(new URL(import.meta.url));
          env.log("read a real file");
        },
        b: async (env) => {
          for (;;) await env.sleep(1);
        },
      },
    });
    const error = await run(scenario, plan(), { maxEvents: 5_000_000 }).catch((e) => e);
    expect(error).toMatchObject({ code: "escape" });
    expect(error.message).toMatch(/something outside the simulation/);
  });

  test("dates with explicit values, and console.log, are fine", async () => {
    const scenario = node((env) => {
      const date = new Date(0);
      expect(date).toBeInstanceOf(Date);
      expect(Date.UTC(1970, 0, 1)).toBe(0);
      console.log("a message from simulated code");
      env.log(date.toISOString());
    });
    const trace = await run(scenario, plan());
    expect(logs(trace)).toEqual([[3, "n1", "1970-01-01T00:00:00.000Z"]]);
  });
});

test("a console method replaced between runs is respected", async () => {
  const scenario = node(() => console.info("hello"));
  await run(scenario, plan());
  const spy = vi.spyOn(console, "info").mockImplementation(() => {});
  await run(scenario, plan());
  expect(spy).toHaveBeenCalledExactlyOnceWith("hello");
  spy.mockRestore();
});

test("other code in the process sees real globals while a run is in progress", async () => {
  let running = true;
  const busy = sim({
    duration: 3000,
    nodes: {
      a: async (env) => {
        for (;;) await env.sleep(1);
      },
    },
  });
  let ticks = 0;
  const outside = (async () => {
    while (running) {
      expect(Date.now()).toBeGreaterThan(1e12);
      Math.random();
      await new Promise((resolve) => setTimeout(resolve, 0));
      ticks++;
    }
  })();
  const trace = await run(busy, plan());
  running = false;
  await outside;
  expect(trace.violation).toBe(null);
  expect(ticks).toBeGreaterThan(2);
});

describe("rejections nobody handles", () => {
  test("end the run with an error instead of crashing the process", async () => {
    const scenario = node(() => {
      void (async () => {
        await null;
        throw new Error("lost");
      })();
    });
    const error = await run(scenario, plan()).catch((e) => e);
    expect(error).toMatchObject({ code: "unhandled-rejection" });
    expect(error.message).toContain("lost");
  });
  test("are not reported if handled within the same step", async () => {
    const scenario = node(async () => {
      const failed = Promise.reject(new Error("handled"));
      await null;
      await failed.catch(() => {});
    });
    expect((await run(scenario, plan())).violation).toBe(null);
  });
});

describe("runaways", () => {
  test("too many events", async () => {
    const scenario = sim({
      nodes: {
        a: async (env) => {
          for (;;) await env.sleep(0.01);
        },
      },
    });
    const error = await run(scenario, plan(), { maxEvents: 500 }).catch((e) => e);
    expect(error).toMatchObject({ code: "runaway" });
    expect(error.message).toMatch(/500 events/);
  });
  test("time standing still", async () => {
    const scenario = node(async (env) => {
      for (;;) await env.sleep(0);
    });
    const error = await run(scenario, plan()).catch((e) => e);
    expect(error).toMatchObject({ code: "runaway" });
    expect(error.message).toMatch(/time is stuck at 3 ms/);
  });
  test("one handler that never stops sending", async () => {
    const scenario = node((env) => {
      for (;;) env.send("n1", {});
    });
    await expect(run(scenario, plan())).rejects.toMatchObject({ code: "runaway" });
  });
  test("one handler that waits by reading the clock", async () => {
    const scenario = node((env) => {
      while (env.now() < 50);
    });
    const error = await run(scenario, plan()).catch((e) => e);
    expect(error).toMatchObject({ code: "runaway" });
    expect(error.message).toMatch(/clock/);
  });
});

describe("several runs in one process", () => {
  test("concurrent calls are safe and give the same traces as separate ones", async () => {
    const scenario = node((env) => env.log(`${env.random()}`));
    const seeds = [1, 2, 3, 4, 5];
    const alone: string[] = [];
    for (const seed of seeds) alone.push((await run(scenario, plan({ seed }))).hash);
    const together = await Promise.all(seeds.map((seed) => run(scenario, plan({ seed }))));
    expect(together.map((trace) => trace.hash)).toEqual(alone);
    expect(new Set(alone).size).toBe(5);
  });
  test("a failing run does not block the next", async () => {
    const [bad, good] = await Promise.allSettled([
      run(
        node(() => Math.random()),
        plan(),
      ),
      run(
        node(() => {}),
        plan(),
      ),
    ]);
    expect(bad.status).toBe("rejected");
    expect(good.status).toBe("fulfilled");
  });
  test("a run inside a run is refused, not deadlocked", async () => {
    const scenario = node(() =>
      run(
        node(() => {}),
        plan(),
      ),
    );
    await expect(run(scenario, plan())).rejects.toMatchObject({ code: "nested-run" });
  });
});

describe("bad input", () => {
  const scenario = sim({ nodes: { a: () => {} } });
  test.each<[string, object, RegExp]>([
    ["unknown version", { version: 2 }, /version/],
    ["fractional seed", { seed: 1.5 }, /seed/],
    ["unknown jitter", { jitter: "wild" }, /jitter/],
    [
      "unknown node",
      { faults: [{ id: "f", kind: "pause", node: "zz", at: 1, duration: 1 }] },
      /"f".*zz/,
    ],
    [
      "negative time",
      { faults: [{ id: "f", kind: "pause", node: "a", at: -1, duration: 1 }] },
      /"f".*at/,
    ],
    ["unknown fault", { faults: [{ id: "f", kind: "meteor" }] }, /meteor/],
    [
      "duplicate ids",
      {
        faults: [
          { id: "f", kind: "drop", message: "x" },
          { id: "f", kind: "drop", message: "y" },
        ],
      },
      /"f".*twice/,
    ],
    [
      "partition without sides",
      { faults: [{ id: "f", kind: "partition", at: 1, duration: 1 }] },
      /groups/,
    ],
    ["op after the end", { ops: [{ id: "o", client: "c", at: 1e6, input: null }] }, /"o".*at/],
    ["client named like a node", { ops: [{ id: "o", client: "a", at: 1, input: null }] }, /"a"/],
  ])("%s is refused clearly", async (_name, parts, message) => {
    const error = await run(scenario, plan(parts)).catch((e) => e);
    expect(error).toMatchObject({ code: "invalid-plan" });
    expect(error.message).toMatch(message);
  });
  test.each<[string, object, RegExp]>([
    ["an unknown kind of fault", { faults: { crashes: { max: 1 } } }, /faults.*"crashes".*crash/],
    ["a budget that is a number", { faults: { crash: 2 } }, /faults\.crash.*max/],
    ["a budget without max", { faults: { crash: {} } }, /faults\.crash.*max/],
    ["no fault budget", { faults: undefined }, /faults/],
    ["an unknown option", { faults: { crash: { max: 1, restart: [1, 2] } } }, /"restart"/],
    ["a range backwards", { faults: { pause: { max: 1, duration: [9, 1] } } }, /duration/],
    ["a missing range", { faults: { delay: { max: 1 } } }, /delay\.by/],
    ["a window that is a number", { faults: { window: 5 } }, /window/],
    ["an unknown disk mode", { faults: { crash: { max: 1, disk: ["lost"] } } }, /"lost"/],
    ["an unknown property", { invariant: { x: () => "bad" } }, /"invariant"/],
    ["a missing name", { name: undefined }, /name must be/],
    ["a check that is not a function", { invariants: { x: true } }, /invariants.*"x"/],
    ["a model that is not one", { model: { step: () => false } }, /model/],
  ])("%s in a scenario is refused, not ignored", async (_name, parts, message) => {
    const bad = { ...scenario, ...parts } as AnyScenario;
    const error = await run(bad, plan()).catch((e) => e);
    expect(error).toMatchObject({ code: "invalid-scenario" });
    expect(error.message).toMatch(message);
  });

  // Types are not checked when Node runs a .ts file, and `history.reverse()` is easily written.
  test.each<[string, (world: World) => unknown]>([
    ["history", ({ history }) => (history as unknown[]).reverse()],
    ["history entries", ({ history }) => Object.assign(history[0] ?? {}, { status: "ok" })],
    ["inputs", ({ history }) => Object.assign((history[0]?.input as object) ?? {}, { n: 2 })],
    ["events", ({ events }) => (events as unknown[]).sort()],
    ["events", ({ events }) => (events as unknown[]).pop()],
    ["nodes", ({ nodes }) => Object.assign(nodes.a!, { up: false })],
    ["the world", (world) => Object.assign(world, { t: 0 })],
  ])("a check that modifies %s is an error, and cannot change the run", async (_name, modify) => {
    const ops = ["o", "p"].map((id) => ({ id, client: "c", at: 1, input: { n: 1 } }));
    const nosy = {
      ...scenario,
      invariants: { nosy: (w: World) => modify(w) === undefined || true },
    };
    await expect(run(nosy as AnyScenario, plan({ ops }))).rejects.toMatchObject({
      code: "scenario-threw",
    });
    const quiet = {
      ...scenario,
      invariants: {
        quiet: (w: World) => {
          try {
            modify(w);
          } catch {}
          return true;
        },
      },
    } as AnyScenario;
    const trace = await run(quiet, plan({ ops }));
    expect(trace.hash).toBe((await run(scenario, plan({ ops }))).hash);
    trace.events.reverse(); // The trace belongs to the caller.
    trace.history.reverse();
  });

  test("a check that returns a promise is an error, not a violation", async () => {
    const late = async () => true as const;
    for (const kind of ["invariants", "eventually"]) {
      const bad = { ...scenario, [kind]: { late } } as unknown as AnyScenario;
      const error = await run(bad, plan()).catch((e) => e);
      expect(error).toMatchObject({ code: "scenario-threw" });
      expect(error.message).toMatch(/"late".*promise/);
    }
  });

  test("node names must be usable in message keys", async () => {
    const bad = sim({ nodes: { "a>b": () => {} } });
    await expect(run(bad, plan())).rejects.toMatchObject({ code: "invalid-scenario" });
  });
});
