import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { check, models, type Plan, run, thrownAt, ViolationError } from "../src/index.ts";
import { reorder, wal } from "./bugs.ts";
import { sim } from "./helpers.ts";

test("resolves with what was done if nothing was found", async () => {
  const fine = sim({ nodes: { n: (env) => env.observe("up") } });
  expect(await check(fine, { runs: 20 })).toEqual({ runs: 20, undecided: 0 });
});

test("rejects with a readable, shrunk failure", async () => {
  const error: ViolationError = await check(wal, { runs: 500 }).catch((e) => e);
  expect(error).toBeInstanceOf(ViolationError);
  // Test runners print those, and a trace is long.
  expect(Object.keys(error)).not.toContain("trace");
  expect(error.oneMinimal).toBe(true);
  expect(error.trace.violation!.name).toBe("confirmed entries stay");
  expect(error.message.replace(/ in run \d+/, " in run N")).toMatchInlineSnapshot(`
    "After a crash of db, at 10.1 ms: "confirmed entries stay" is violated: e3 is gone

    What it takes, found in run N (without any one of these it does not happen):
      - at 0 ms, alice starts op2: "e3"
      - at 10 ms, the power fails on db, losing what is not synced; it starts again at once

    What happened:
         0 ms  alice started op2: "e3"
        10 ms  the power failed on db (crash1); wal had changes that were not synced, and they are gone
        10 ms  db started again
      10.1 ms  alice's op2 finished
      10.1 ms  db's read of wal completed
      10.1 ms  db's state became []
      10.1 ms  "confirmed entries stay" is violated: e3 is gone

    To run exactly this again, use check(scenario, { plan }) with:
    const plan = {"version":1,"seed":1,"ops":[{"id":"op2","client":"alice","at":0,"input":"e3"}],"faults":[{"id":"crash1","kind":"crash","node":"db","at":10,"restartAfter":0,"disk":"lose-unsynced"}],"jitter":"calm"};
    "
  `);
});

test("the plan in the message can be pasted into a test", async () => {
  const error: ViolationError = await check(reorder).catch((e) => e);
  const plan = JSON.parse(error.message.split("const plan = ")[1]!.split(";\n")[0]!) as Plan;
  expect((await run(reorder, plan)).hash).toBe(error.trace.hash);
  // With a plan, nothing is searched or shrunk.
  const again: ViolationError = await check(reorder, { plan }).catch((e) => e);
  expect(again.trace.hash).toBe(error.trace.hash);
  const { faults: _, ...calm } = plan;
  expect(await check(reorder, { plan: { ...calm, faults: [] } })).toEqual({
    runs: 1,
    undecided: 0,
  });
});

test("is reproducible", async () => {
  const fail = (seed: number) => check(reorder, { seed }).catch((e) => e.message);
  expect(await fail(3)).toBe(await fail(3));
});

test("does not pass if nothing was run", async () => {
  const fine = sim({});
  // As in `runs: Number(process.env.RUNS)` when the variable is not set.
  for (const runs of [Number.NaN, 0, -1, 2.5, "9" as unknown as number]) {
    await expect(check(fine, { runs }), `${runs}`).rejects.toThrow(RangeError);
  }
  const signal = { aborted: true };
  await expect(check(fine, { signal })).rejects.toMatchObject({ code: "undecided" });
  expect(await check(fine, { runs: 1 })).toMatchObject({ runs: 1 });
});

test("does not pass if the history could never be judged", async () => {
  const hard = sim({
    client: async (env, { input }) => (input.type === "read" ? ["never"] : env.sleep(1e6)),
    model: models.log(),
    workload: () =>
      [...Array(12).keys(), null].map((value) => ({
        id: `op${value ?? "read"}`,
        client: "c",
        at: 0,
        input: value === null ? { type: "read" } : { type: "append", value },
      })),
  });
  await expect(check(hard, { runs: 2 })).rejects.toMatchObject({ code: "undecided" });
});

test("works in node:test", () => {
  const dir = mkdtempSync(join(tmpdir(), "badluck-"));
  try {
    const url = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
    const file = join(dir, "wal.test.ts");
    writeFileSync(
      file,
      `import { test } from "node:test";
       import { check } from ${url("../src/index.ts")};
       import { wal } from ${url("./bugs.ts")};
       test("fine", () => check({ ...wal, faults: {} }, { runs: 20 }));
       test("broken", () => check(wal));`,
    );
    const env = { ...process.env, NODE_TEST_CONTEXT: undefined };
    let output = "";
    try {
      execFileSync(process.execPath, ["--test", "--test-reporter=tap", file], {
        env,
        stdio: "pipe",
      });
    } catch (error) {
      output = String((error as { stdout: Buffer }).stdout);
    }
    expect(output).toContain("ok 1 - fine");
    expect(output).toContain("not ok 2 - broken");
    expect(output).toContain('"confirmed entries stay" is violated');
    expect(output).toContain("the power fails on db");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("says which line threw, also if the disk refused what it asked for", async () => {
  const sync = (path: string) =>
    sim({ nodes: { n: async (env) => void (await env.disk.fsync(path)) } });
  const error: ViolationError = await check(sync("nope")).catch((e) => e);
  const line = Number(/check\.test\.ts:(\d+):\d+$/.exec(thrownAt(error.trace.violation!)!)![1]);
  const source = readFileSync(new URL(import.meta.url), "utf8").split("\n");
  expect(source[line - 1]).toContain("env.disk.fsync(path)");
  expect(error.message).toContain(`Thrown at ${thrownAt(error.trace.violation!)}\n`);
});
