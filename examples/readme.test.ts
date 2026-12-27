import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { exhibits } from "../packages/museum/src/index.ts";

// What the README shows must be what the commands print.

const root = fileURLToPath(new URL("..", import.meta.url));
const readme = await readFile(join(root, "README.md"), "utf8");
let cwd: string;
beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "badluck-readme-"));
});
afterAll(() => rm(cwd, { recursive: true }));

function badluck(...args: string[]) {
  const main = join(root, "packages/cli/src/main.ts");
  return new Promise<{ code: unknown; stdout: string }>((resolve) => {
    execFile(process.execPath, [main, ...args], { cwd }, (error, stdout) =>
      resolve({ code: error?.code ?? 0, stdout }),
    );
  });
}

function blockAfter(marker: string) {
  const block = readme.split(`<!-- ${marker} -->\n`)[1]?.match(/^```\w*\n(.*?)^```$/ms)?.[1];
  if (!block) throw new Error(`no block after "${marker}"`);
  return block;
}

test("the failure is the one that the example gives", { timeout: 30_000 }, async () => {
  const { code, stdout } = await badluck("run", join(root, "examples/likes.scenario.ts"));
  expect(code).toBe(1);
  expect(stdout).toContain(blockAfter("output: run examples/likes.scenario.ts"));
  expect(stdout).toContain(`Found in run ${readme.match(/It took (\d+) runs/)?.[1]} `);
});

test("the server is the one that init writes", async () => {
  await badluck("init");
  const written = await readFile(join(cwd, "counter.scenario.ts"), "utf8");
  expect(written).toContain(blockAfter("from: init"));
});

test("the lines of the example are in the example", async () => {
  const source = await readFile(join(root, "examples/likes.scenario.ts"), "utf8");
  const lines = source.split("\n").map((line) => line.trim());
  const shown =
    readme
      .match(/```ts\n(slots.*?)```/s)?.[1]
      ?.trim()
      .split("\n") ?? [];
  expect(shown.length).toBeGreaterThan(3);
  for (const line of shown) expect(lines).toContain(line);
});

test("each exhibit is listed with one of its sources", () => {
  const rows = readme.split("\n").filter((line) => line.startsWith("| `"));
  expect(rows).toHaveLength(exhibits.length);
  for (const { slug, sources } of exhibits) {
    const row = rows.find((line) => line.startsWith(`| \`${slug}\``));
    expect(
      sources.some(({ url }) => row?.includes(`(${url})`)),
      slug,
    ).toBe(true);
  }
});
