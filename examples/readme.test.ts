import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { exhibits } from "../packages/museum/src/index.ts";

// What the README shows must be what the commands print.

const site = "https://vaibhaav-tiwari.github.io/badluck/";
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

test("the overwritten item is the one that the museum's lock loses", async () => {
  const lock = ["run", "museum:lock-without-fencing", "--seed", "1"];
  const { code, stdout } = await badluck(...lock);
  expect(code).toBe(1);
  expect(stdout).toContain(blockAfter("output: run museum:lock-without-fencing"));
  const { stdout: json } = await badluck(...lock, "--json");
  const { runs, hash } = JSON.parse(json);
  expect(readme).toContain(`On run ${runs} `);
  expect(readme).toContain(`\`${hash}\``);
});

test("the failure is the one that the example gives", async () => {
  const { code, stdout } = await badluck("run", join(root, "examples/likes.scenario.ts"));
  expect(code).toBe(1);
  expect(stdout).toContain(blockAfter("output: run examples/likes.scenario.ts"));
  expect(stdout).toContain(`Found in run ${readme.match(/It took (\d+) runs/)?.[1]} `);
});

test("the server is the one that init writes", async () => {
  await badluck("init");
  const written = await readFile(join(cwd, "counter.scenario.ts"), "utf8");
  expect(written).toContain(blockAfter("from: init"));
  expect(written).toContain(blockAfter("from: init, the rest"));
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

test("each exhibit is listed with its page and one of its sources", () => {
  const entries = readme
    .split("\n- ")
    .slice(1)
    .filter((entry) => entry.includes(`(${site}#/museum/`));
  expect(entries).toHaveLength(exhibits.length);
  for (const { slug, title, sources } of exhibits) {
    const entry = entries.find((text) => text.startsWith(`[${title}](${site}#/museum/${slug})`));
    expect(entry, slug).toContain(`\`${slug}\``);
    expect(
      sources.some(({ url }) => entry?.includes(`(${url})`)),
      slug,
    ).toBe(true);
  }
});

test("the odds are those of the exhibits", () => {
  const shown = [...readme.matchAll(/^\| `([\w-]+)` +\| +([\d,]+) \|$/gm)];
  expect(shown.length).toBeGreaterThan(3);
  for (const [, slug, failures] of shown) {
    const { odds } = exhibits.find((exhibit) => exhibit.slug === slug)!;
    expect(odds, slug).toEqual({ failures: Number(failures!.replace(",", "")), runs: 20_000 });
  }
});

test("each picture exists", async () => {
  const pictures = [...readme.matchAll(/(?:src|srcset)="(docs\/[^"]+)"/g)].map(
    (match) => match[1]!,
  );
  expect(pictures.length).toBeGreaterThan(0);
  for (const path of pictures) expect((await stat(join(root, path))).size, path).toBeGreaterThan(0);
});
