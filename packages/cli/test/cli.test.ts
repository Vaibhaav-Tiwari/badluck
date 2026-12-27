import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const fixtures = fileURLToPath(new URL("./fixtures", import.meta.url));
const core = fileURLToPath(new URL("../../core", import.meta.url));
/** For the environment: time only goes by when the scenario calls `pass`. */
const clock = { NODE_OPTIONS: `--import=${new URL("./clock.ts", import.meta.url)}` };

let dir: string;
beforeEach(() => {
  // A user's project: their files, and badluck installed.
  dir = mkdtempSync(join(tmpdir(), "badluck-cli-"));
  cpSync(fixtures, dir, { recursive: true });
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(core, join(dir, "node_modules", "badluck"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
});
afterEach(() => rmSync(dir, { recursive: true }));

function badluck(args: string[], env: Record<string, string> = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [main, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
    timeout: 60_000,
  });
  return { status, stdout, stderr };
}
const json = (args: string[], env?: Record<string, string>) => {
  const { status, stdout, stderr } = badluck([...args, "--json"], env);
  try {
    return { status, stderr, output: JSON.parse(stdout) };
  } catch {
    throw new Error(`not JSON: ${stdout}\n${stderr}`);
  }
};

/** Hangs in the fourth run, after the search, its replay and that of the shrinker. */
const hangsWhenShrunk = (hang: string) => `
  let runs = 0;
  const few = ({ history }) => {
    if (++runs > 3) { ${hang}; for (;;); }
    return history.length < 9 || "nine";
  };
  export default { name: "long", nodes: {}, client: async () => null, faults: {}, duration: 100,
    workload: (gen) => gen.ops({ count: 9, clients: ["c"], input: () => null }),
    eventually: { few } };`;

describe("run", () => {
  test("shows a violation, saves it, and prints the command that repeats it", () => {
    const { status, stdout } = badluck(["run", "ledger.ts"]);
    expect(status).toBe(1);
    const [file] = readdirSync(join(dir, "badluck-cases"));
    expect(file).toMatch(/^ledger-[0-9a-f]{8}\.json$/);
    const command = `badluck replay badluck-cases/${file}`;
    expect(stdout).toContain(command);
    const stable = stdout.replaceAll(file!, "CASE.json").replace(/, [\d.]+ s\)/, ", N s)");
    expect(stable).toMatchInlineSnapshot(`
      "✗ "confirmed entries stay" is violated
        e3 is gone (at 10.1 ms)

      What it takes. Without any one of these it does not happen.
        • at 0 ms, alice starts op2: "e3"
        • at 10 ms, the power fails on db, losing what is not synced; it starts again at once

        ms  alice     db
         0  ┬         │  op2 starts "e3"
         5  │───add──▶│
        10  │         ✗  db crashes (crash1)
        10  │         ○  db restarts
      10.1  │◀─added──│
      10.1  ┴         │  op2 done
      10.1  │         │  ✗ "confirmed entries stay" is violated

      What happened
           0 ms  alice started op2: "e3" #2
          10 ms  the power failed on db (crash1); wal had changes that were not synced, and they are gone #12
          10 ms  db started again #13
        10.1 ms  alice's op2 finished #16
        10.1 ms  db's read of wal completed #17
        10.1 ms  db's state became [] #18
        10.1 ms  "confirmed entries stay" is violated: e3 is gone #17

      Found in run 1 (seed 1, N s).
      Saved as badluck-cases/CASE.json. To run it again:

        badluck replay badluck-cases/CASE.json
      "
    `);

    const again = badluck(command.split(" ").slice(1));
    expect(again.status).toBe(1);
    expect(again.stdout).toContain("Reproduced exactly");
    expect(again.stdout).not.toContain("Saved as");
  });

  test("says what was tried when nothing is found, and promises nothing", () => {
    const { status, stdout } = badluck(["run", "ledger.ts", "--runs", "60"], { FIXED: "1" });
    expect(status).toBe(0);
    expect(stdout).toMatch(/No violation found in 60 runs/);
    expect(stdout).toMatch(/not a proof/);
    expect(existsSync(join(dir, "badluck-cases"))).toBe(false);
  });

  test("--json prints one object and nothing else", () => {
    const { status, output } = json(["run", "ledger.ts"]);
    expect(status).toBe(1);
    expect(output).toMatchObject({
      result: "violation",
      scenario: "ledger",
      violation: { kind: "invariant", name: "confirmed entries stay" },
      oneMinimal: true,
      plan: { jitter: "calm", faults: [{ kind: "crash" }] },
      caseFile: expect.stringMatching(/^badluck-cases\//),
    });
    expect(output.removals).toHaveLength(2);
    const passed = json(["run", "ledger.ts", "--runs", "30"], { FIXED: "1" });
    expect(passed.status).toBe(0);
    expect(passed.output).toMatchObject({ result: "none", runs: 30, undecided: 0 });
  });

  test("the case file has the trace and no paths of this machine", () => {
    const { output } = json(["run", "ledger.ts", "--out", "sub/my case.json"]);
    expect(output.caseFile).toBe("sub/my case.json");
    expect(output.replay).toBe("badluck replay 'sub/my case.json'");
    const text = readFileSync(join(dir, "sub", "my case.json"), "utf8");
    expect(text).not.toContain(dir);
    expect(JSON.parse(text)).toMatchObject({
      format: "badluck-case",
      version: 1,
      source: { file: "../ledger.ts", scenario: null },
      trace: { plan: output.plan, events: expect.any(Array), hash: expect.any(String) },
      shrunk: { oneMinimal: true },
    });
    expect(badluck(["replay", "sub/my case.json"]).status).toBe(1);
  });

  test("nor does the case of an exception, whose stack trace is full of them", () => {
    writeFileSync(
      join(dir, "throws.ts"),
      `import ledger from "./ledger.ts";
       export default { ...ledger, nodes: { db: () => { throw new Error("oops"); } } };`,
    );
    const { output } = json(["run", "throws.ts"]);
    expect(output.violation).toMatchObject({ kind: "exception", name: "Error" });
    const text = readFileSync(join(dir, output.caseFile), "utf8");
    expect(text).toContain("oops");
    expect(text).not.toContain("throws.ts:");
    expect(text).not.toContain(dir);
    // A person who can see the code is told the line.
    for (const command of [
      ["run", "throws.ts"],
      ["replay", output.caseFile],
    ]) {
      expect(badluck(command).stdout).toContain("thrown at throws.ts:2:63\n");
    }
  });

  test("is reproducible, and the seed matters", () => {
    const plan = (seed: string) =>
      json(["run", "ledger.ts", "--no-shrink", "--seed", seed]).output.plan;
    expect(plan("7")).toEqual(plan("7"));
    expect(plan("7")).not.toEqual(plan("7000"));
  });

  test("workers share the runs", () => {
    const passed = json(["run", "ledger.ts", "--runs", "50", "--workers", "3"], { FIXED: "1" });
    expect(passed.output).toMatchObject({ result: "none", runs: 50 });
    const failed = json(["run", "ledger.ts", "--workers", "2"]);
    expect(failed.output).toMatchObject({ result: "violation", oneMinimal: true });
    // One worker with the reported seed finds the same thing.
    const seed = String(failed.output.seed);
    const alone = json(["run", "ledger.ts", "--seed", seed]);
    expect(alone.output.plan).toEqual(failed.output.plan);
  });

  test("--time ends the search", () => {
    writeFileSync(
      join(dir, "timed.ts"),
      `import ledger from "./ledger.ts";
       export default { ...ledger, workload: (gen) => (pass(100), ledger.workload(gen)) };`,
    );
    const env = { ...clock, FIXED: "1" };
    const { status, output } = json(["run", "timed.ts", "--time", "1s", "--no-guided"], env);
    expect(status).toBe(0);
    expect(output.runs).toBe(10);
  });

  test("runs that could not be judged are not counted as passed", () => {
    const source = (workload: string) => `
      const inputs = [...Array(12).keys(), "read"];
      const hard = inputs.map((input) => ({ id: "op" + input, client: "c", at: 0, input }));
      export default { name: "hard", nodes: {}, faults: {}, duration: 100, workload: ${workload},
        client: (env, { input }) => (input === "read" ? ["never"] : env.sleep(1e6)),
        model: { initial: () => [], step: (s, i) => i !== "read" && { state: [...s, i] } } };`;
    writeFileSync(join(dir, "hard.ts"), source("() => hard"));
    const all = json(["run", "hard.ts", "--runs", "2"]);
    expect(all).toMatchObject({ status: 2, output: { result: "error", code: "undecided" } });

    writeFileSync(join(dir, "hard.ts"), source("(gen) => (gen.bool() ? hard : [])"));
    const { output } = json(["run", "hard.ts", "--runs", "6", "--no-guided"]);
    expect(output).toMatchObject({ result: "none", runs: 6 });
    expect(output.undecided).toBeGreaterThan(0);
    expect(output.undecided).toBeLessThan(6);
    const { status, stdout } = badluck(["run", "hard.ts", "--runs", "6", "--no-guided"]);
    expect(status).toBe(0);
    expect(stdout).toContain(`In ${output.undecided} of them the linearizability checker gave up`);
  });

  test("claims that each part is needed only if that was tried", () => {
    const claim = "Without any one of these";
    const asFound = badluck(["run", "ledger.ts", "--no-shrink"]).stdout;
    expect(asFound).toContain("What it takes.");
    expect(asFound).not.toContain(claim);

    const { caseFile } = json(["run", "ledger.ts"]).output;
    expect(badluck(["replay", caseFile]).stdout).toContain(claim);
    // It was tried with other code.
    const file = join(dir, "ledger.ts");
    const text = readFileSync(file, "utf8");
    writeFileSync(
      file,
      text.replace("env.observe(entries);", 'env.log("new");\n  env.observe(entries);'),
    );
    const changed = badluck(["replay", caseFile]).stdout;
    expect(changed).toContain("the run differs from the saved one");
    expect(changed).not.toContain(claim);
  });

  test("a search that ran out of time before the first run did not pass", () => {
    const { status, output } = json(["run", "ledger.ts", "--time", "0.0001ms"]);
    expect(status).toBe(2);
    expect(output).toMatchObject({ result: "error", code: "undecided" });
  });

  test("a violation is reported even if shrinking it gets stuck", () => {
    writeFileSync(join(dir, "long.ts"), hangsWhenShrunk("pass(1000)"));
    const { status, stdout, stderr } = badluck(["run", "long.ts", "--stall", "1s"], clock);
    expect(stderr).toMatch(/could not be shrunk.*infinite loop/s);
    expect(stdout).toContain('"few" still does not hold');
    expect(stdout).not.toContain("Without any one of these");
    expect(stdout).toContain("badluck replay");
    expect(status).toBe(1);
  });

  test("shrinking that takes long is not mistaken for an infinite loop", () => {
    // All eight operations are needed, so that nothing the shrinker tries succeeds for a while.
    writeFileSync(
      join(dir, "slow.ts"),
      `export default { name: "slow", nodes: {}, client: async () => null, faults: {},
         duration: 100, workload: (gen) => gen.ops({ count: 8, clients: ["c"], window: [0, 0],
           input: () => null }),
         eventually: { few: ({ history }) => {
           console.log("another 400 ms");
           pass(400);
           return history.length < 8 || "eight";
         } } };`,
    );
    const { status, output, stderr } = json(["run", "slow.ts", "--stall", "1s"], clock);
    expect(stderr).not.toContain("infinite loop");
    expect(status).toBe(1);
    expect(output.oneMinimal).toBe(true);
    // The search, two replays, and an attempt without each operation. Three of them exceed --stall.
    expect(stderr.match(/another 400 ms/g)!.length).toBeGreaterThanOrEqual(11);
  });

  test("Ctrl-C while shrinking keeps what was found", async () => {
    writeFileSync(join(dir, "long.ts"), hangsWhenShrunk('console.log("hanging")'));
    const child = spawn(process.execPath, [main, "run", "long.ts"], { cwd: dir });
    let stdout = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.once("data", () => child.kill("SIGINT"));
    const [status] = await once(child, "close");
    expect(status).toBe(1);
    expect(stdout).toContain('"few" still does not hold');
    expect(readdirSync(join(dir, "badluck-cases"))).toHaveLength(1);
  });

  test("a violation is reported even if it cannot be saved", () => {
    const { status, output, stderr } = json(["run", "ledger.ts", "--out", "package.json/x.json"]);
    expect(status).toBe(1);
    expect(output).toMatchObject({ result: "violation", caseFile: null, replay: null });
    expect(output.plan.faults).toHaveLength(1);
    expect(stderr).toMatch(/could not be saved/);
  });

  test("ends when it is done, whatever the user's module keeps open", () => {
    writeFileSync(
      join(dir, "open.ts"),
      `import ledger from "./ledger.ts";
       setInterval(() => {}, 1000);
       export default ledger;`,
    );
    // One that does not end is killed, and then has no status.
    const { status, output } = json(["run", "open.ts"]);
    expect(status).toBe(1);
    expect(json(["replay", output.caseFile]).status).toBe(1);
    expect(json(["shrink", output.caseFile]).status).toBe(1);
  });

  test("a misspelled property is named, whichever it is", () => {
    const write = (from: string) =>
      writeFileSync(
        join(dir, "typo.ts"),
        `import ledger from "./ledger.ts";
         const { ${from}, ...rest } = ledger;
         export default { ...rest, ${from}s: ${from} };`,
      );
    for (const name of ["duration", "workload", "name"]) {
      write(name);
      const { status, stderr } = badluck(["run", "typo.ts"]);
      expect(status).toBe(2);
      expect(stderr).toContain(`unknown property "${name}s"`);
    }
  });

  test("a file with several scenarios needs a choice", () => {
    const { status, stderr } = badluck(["run", "several.ts"]);
    expect(status).toBe(2);
    expect(stderr).toMatch(/safe.*unsafe/s);
    expect(stderr).toContain("--scenario");
    const { output } = json(["run", "several.ts", "--scenario", "unsafe"]);
    expect(output).toMatchObject({ result: "violation", scenario: "unsafe" });
    expect(badluck(["replay", output.caseFile]).status).toBe(1);
  });

  test("works without badluck in the project, if only types are imported", () => {
    rmSync(join(dir, "node_modules"), { recursive: true });
    expect(badluck(["run", "ledger.ts"]).status).toBe(1);
    writeFileSync(
      join(dir, "value.ts"),
      `import { models } from "badluck";
       import ledger from "./ledger.ts";
       export default { ...ledger, name: typeof models.kv };`,
    );
    expect(json(["run", "value.ts"]).output.scenario).toBe("function");
  });

  test("Indeterminate from the user's copy of badluck is recognised", () => {
    // Another copy of the engine, as when the command is installed globally.
    rmSync(join(dir, "node_modules"), { recursive: true });
    const copy = join(dir, "vendor");
    cpSync(join(core, "src"), join(copy, "src"), { recursive: true });
    cpSync(join(core, "package.json"), join(copy, "package.json"));
    mkdirSync(join(dir, "node_modules"));
    symlinkSync(copy, join(dir, "node_modules", "badluck"));
    writeFileSync(
      join(dir, "unsure.ts"),
      `import { Indeterminate } from "badluck";
       import ledger from "./ledger.ts";
       export default { ...ledger, client: async () => { throw new Indeterminate(); } };`,
    );
    expect(json(["run", "unsure.ts", "--runs", "3"])).toMatchObject({
      status: 0,
      output: { result: "none" },
    });
  });
});

describe("replay", () => {
  test("after a fix it says that the violation is gone", () => {
    const { output } = json(["run", "ledger.ts"]);
    const { status, stdout } = badluck(["replay", output.caseFile], { FIXED: "1" });
    expect(status).toBe(0);
    expect(stdout).toContain("does not happen any more");
    expect(json(["replay", output.caseFile], { FIXED: "1" })).toMatchObject({
      status: 0,
      output: { result: "none", reproduced: false },
    });
    expect(json(["replay", output.caseFile]).output).toMatchObject({
      result: "violation",
      reproduced: true,
    });
  });

  test("says so if the bad luck of the plan no longer strikes", () => {
    const source = (type: string) => `
      const nodes = {
        a: (env) => env.send("b", { type: "${type}" }),
        b: (env) => env.onMessage(() => env.observe("greeted")),
      };
      export default { name: "greet", nodes, faults: {}, duration: 100,
        network: { base: 5, jitter: 0, loss: ${type === "hi" ? 1 : 0} },
        client: async () => null, workload: () => [],
        eventually: { greeted: ({ nodes }) => nodes.b.state === "greeted" || "silence" } };`;
    const file = join(dir, "greet.ts");
    writeFileSync(file, source("hi"));
    const { output } = json(["run", "greet.ts"]);
    expect(output.plan.faults).toMatchObject([{ kind: "drop", message: "a>b#hi#0" }]);
    // Renamed, not fixed: losing the message would still break it.
    writeFileSync(file, source("hello"));
    const { status, stdout } = badluck(["replay", output.caseFile]);
    expect(status).toBe(0);
    expect(stdout).toMatch(/drop1 had no effect/);
    expect(json(["replay", output.caseFile]).output.unusedFaults).toEqual(["drop1"]);
  });

  test("an unknown verdict is not a pass", () => {
    const source = (model: string) => `
      const inputs = [...Array(12).keys(), "read"];
      export default { name: "hard", nodes: {}, faults: {}, duration: 100,
        client: (env, { input }) => (input === "read" ? ["never"] : env.sleep(1e6)),
        workload: () => inputs.map((input) => ({ id: "op" + input, client: "c", at: 0, input })),
        model: { initial: () => [], step: ${model} } };`;
    const file = join(dir, "hard.ts");
    writeFileSync(file, source("(s, i, o) => !o.known && { state: s }"));
    const { output } = json(["run", "hard.ts", "--no-shrink"]);
    expect(output.violation.name).toBe("linearizable");
    writeFileSync(file, source('(s, i) => i !== "read" && { state: [...s, i] }'));
    expect(json(["replay", output.caseFile])).toMatchObject({
      status: 2,
      output: { result: "error", code: "undecided" },
    });
  });

  test("a scenario that behaves differently every time is a harness error", () => {
    const { output } = json(["run", "ledger.ts"]);
    writeFileSync(
      join(dir, "ledger.ts"),
      `let runs = 0;
       export default { name: "ledger", nodes: { db: (env) => env.observe(++runs) },
         client: async () => null, workload: () => [], faults: {}, duration: 300 };`,
    );
    const { status, stderr } = badluck(["replay", output.caseFile]);
    expect(status).toBe(2);
    expect(stderr).toMatch(/did something else/);
  });
});

test("shrink reduces a case that was saved as found", () => {
  const { output } = json(["run", "ledger.ts", "--no-shrink"]);
  expect(output.oneMinimal).toBe(false);
  const before = output.plan.ops.length + output.plan.faults.length;
  const shrunk = json(["shrink", output.caseFile]);
  expect(shrunk.status).toBe(1);
  expect(shrunk.output.oneMinimal).toBe(true);
  expect(shrunk.output.caseFile).toMatch(/\.min\.json$/);
  const { plan } = shrunk.output;
  expect(plan.ops.length + plan.faults.length).toBeLessThan(before);
  expect(badluck(["replay", shrunk.output.caseFile]).status).toBe(1);
});

describe("museum", () => {
  test("lists the exhibits", () => {
    const { status, stdout } = badluck(["museum"]);
    expect(status).toBe(0);
    expect(stdout).toContain("wal-ack-before-fsync");
    expect(json(["museum"]).output[0]).toMatchObject({ slug: expect.any(String) });
  });

  test("shows one exhibit: the bug, and that the fix holds under the same plan", () => {
    const { status, stdout } = badluck(["museum", "wal-ack-before-fsync"]);
    expect(status).toBe(0);
    expect(stdout).toContain("Acknowledged before fsync");
    expect(stdout).toContain('"acknowledged entries are kept" is violated');
    expect(stdout).toMatch(/fixed version.*no violation/is);
    expect(stdout).toContain("https://");
  });

  test("exhibits can be searched like any other scenario", () => {
    const { status, output } = json(["run", "museum:wal-ack-before-fsync"]);
    expect(status).toBe(1);
    expect(badluck(["replay", output.caseFile]).status).toBe(1);
    expect(badluck(["run", "museum:wal-ack-before-fsync:fixed", "--runs", "20"]).status).toBe(0);
    expect(badluck(["museum", "nope"]).status).toBe(2);
  });
});

test("init writes a scenario that runs, and never overwrites", () => {
  const { status, stdout } = badluck(["init"]);
  expect(status).toBe(0);
  expect(stdout).toContain("badluck run counter.scenario.ts");
  const { output } = json(["run", "counter.scenario.ts"]);
  expect(output).toMatchObject({ result: "violation", oneMinimal: true });
  const file = join(dir, "counter.scenario.ts");
  const text = readFileSync(file, "utf8");
  writeFileSync(file, text.replace("// await env.disk", "await env.disk"));
  expect(badluck(["run", "counter.scenario.ts", "--runs", "500"]).status).toBe(0);
  writeFileSync(file, "mine");
  expect(badluck(["init"]).status).toBe(2);
  expect(readFileSync(file, "utf8")).toBe("mine");
});

describe("mistakes give exit code 2 and a helpful message", () => {
  test.each([
    [[], /Usage/],
    [["dance"], /unknown command "dance"/],
    [["run"], /which file/],
    [["run", "nope.ts"], /nope\.ts/],
    [["run", "ledger.ts", "--speed", "9"], /--speed/],
    [["run", "ledger.ts", "--runs", "many"], /--runs/],
    [["run", "ledger.ts", "--time", "soon"], /--time/],
    [["run", "ledger.ts", "--workers", "0"], /--workers/],
    [["replay", "package.json"], /not a badluck case/],
    [["replay", "no-source.json"], /not a badluck case/],
    [["run", "clock.ts"], /Date\.now\(\)/],
  ] as [string[], RegExp][])("%j", (args, message) => {
    const { status, stderr } = badluck(args);
    expect(stderr).toMatch(message);
    expect(status).toBe(2);
  });

  test("a type imported like a value", () => {
    writeFileSync(join(dir, "types.ts"), 'import { Scenario } from "badluck";');
    const { status, stderr } = badluck(["run", "types.ts"]);
    expect(stderr).toMatch(/types\.ts:1.*Scenario.*`import type`/s);
    expect(stderr).not.toContain("node:internal");
    expect(status).toBe(2);
  });

  test("in JSON too, whatever user code prints", () => {
    const { status, output } = json(["run", "clock.ts"]);
    expect(status).toBe(2);
    expect(output).toMatchObject({ result: "error", code: "escape" });
  });

  test("an infinite loop is noticed", () => {
    const { status, stderr } = badluck(["run", "loop.ts", "--stall", "2s"]);
    expect(status).toBe(2);
    expect(stderr).toMatch(/infinite loop/);
  });
});

test("help and version", () => {
  expect(badluck(["--help"])).toMatchObject({ status: 0, stdout: expect.stringMatching(/Usage/) });
  expect(badluck(["--version"]).stdout).toMatch(/^\d+\.\d+\.\d+/);
});

test("colours only where they are wanted", () => {
  const ansi = "\u001b[";
  expect(badluck(["run", "ledger.ts"]).stdout).not.toContain(ansi);
  expect(badluck(["run", "ledger.ts"], { FORCE_COLOR: "1" }).stdout).toContain(ansi);
  const both = badluck(["run", "ledger.ts"], { FORCE_COLOR: "1", NO_COLOR: "1" });
  expect(both.stdout).not.toContain(ansi);
});
