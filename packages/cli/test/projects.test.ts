import { spawnSync } from "node:child_process";
import {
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

// The first five minutes, in every kind of project that `npm init` and people make.

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const core = fileURLToPath(new URL("../../core", import.meta.url));

let dir: string;
afterEach(() => rmSync(dir, { recursive: true }));

function project(packageJson: string | null) {
  dir = mkdtempSync(join(tmpdir(), "badluck-project-"));
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(core, join(dir, "node_modules", "badluck"));
  if (packageJson !== null) writeFileSync(join(dir, "package.json"), packageJson);
}

function badluck(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [main, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    timeout: 60_000,
  });
  return { status, stdout, stderr };
}

describe.each([
  ["commonjs, as npm init writes it", '{"name":"x","type":"commonjs"}'],
  ["module", '{"name":"x","type":"module"}'],
  ["no type", '{"name":"x"}'],
  ["no package.json", null],
])("in a project with %s", (_, packageJson) => {
  beforeEach(() => project(packageJson));

  test("init, run, fix, run, replay", { timeout: 60_000 }, () => {
    expect(badluck("init")).toMatchObject({ status: 0, stderr: "" });
    const found = badluck("run", "counter.scenario.ts");
    expect(found).toMatchObject({ status: 1, stderr: "" });
    expect(found.stdout).toContain('"confirmed additions are counted" is violated');
    const [name] = readdirSync(join(dir, "badluck-cases"));
    const saved = join("badluck-cases", name!);
    const again = badluck("replay", saved);
    expect(again).toMatchObject({ status: 1, stderr: "" });

    const file = join(dir, "counter.scenario.ts");
    const source = readFileSync(file, "utf8");
    const fixed = source.replace(
      '// await env.disk.fsync("additions");',
      'await env.disk.fsync("additions");',
    );
    expect(fixed).not.toBe(source);
    writeFileSync(file, fixed);
    expect(badluck("run", "counter.scenario.ts")).toMatchObject({ status: 0, stderr: "" });
    expect(badluck("run", "counter.scenario.ts", "--workers", "2")).toMatchObject({
      status: 0,
      stderr: "",
    });
    expect(badluck("replay", saved)).toMatchObject({ status: 0, stderr: "" });
  });

  test("a scenario may import other files", { timeout: 60_000 }, () => {
    badluck("init");
    const source = readFileSync(join(dir, "counter.scenario.ts"), "utf8");
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib/limit.ts"), "export const runs: number = 300;");
    writeFileSync(join(dir, "lib/plain.js"), "import './limit.ts'; export default 5;");
    const imports = 'import { runs } from "./lib/limit.ts";\nimport five from "./lib/plain.js";\n';
    writeFileSync(
      join(dir, "split.ts"),
      imports +
        source.replace("duration: 300", "duration: runs").replace("count: 5", "count: five"),
    );
    expect(badluck("run", "split.ts")).toMatchObject({ status: 1, stderr: "" });
  });
});

test("CommonJS files stay CommonJS, whatever their comments and strings say", () => {
  project('{"type":"commonjs"}');
  badluck("init");
  writeFileSync(
    join(dir, "old.js"),
    "/*\nimport a from 'a';\n*/\nconst text = `\nexport default 1\n`;\n" +
      "module.exports = { five: require('node:path').sep.length * 5, text };",
  );
  writeFileSync(join(dir, "old.ts"), "const n: number = 300;\nmodule.exports = { n };");
  const source = readFileSync(join(dir, "counter.scenario.ts"), "utf8");
  writeFileSync(
    join(dir, "mixed.ts"),
    'import old from "./old.js";\nimport older from "./old.ts";\n' +
      source.replace("count: 5", "count: old.five").replace("duration: 300", "duration: older.n"),
  );
  expect(badluck("run", "mixed.ts")).toMatchObject({ status: 1, stderr: "" });
});

/** As the documentation has it. Node decides about test files before badluck is loaded. */
test.each([
  ["module", "ts"],
  ["commonjs", "mts"],
])("check() works with node:test in a %s project with .%s files", (type, extension) => {
  project(JSON.stringify({ type }));
  badluck("init");
  const scenario = `counter.scenario.${extension}`;
  writeFileSync(join(dir, scenario), readFileSync(join(dir, "counter.scenario.ts")));
  writeFileSync(
    join(dir, `counter.test.${extension}`),
    `import { check } from "badluck";
     import { test } from "node:test";
     import scenario from "./${scenario}";
     test("survives", () => check(scenario, { runs: 100 }));`,
  );
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--test", `counter.test.${extension}`],
    { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH }, timeout: 60_000 },
  );
  expect(stdout).toContain("is violated");
  expect({ status, stderr }).toEqual({ status: 1, stderr: "" });
});
