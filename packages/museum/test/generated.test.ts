import { readFileSync } from "node:fs";
import { run } from "badluck";
import { expect, test } from "vitest";
import { generate } from "../scripts/generate.ts";
import { raftBugs } from "../scripts/raft-bugs.ts";
import { exhibits } from "../src/index.ts";
import { variant } from "./variant.ts";

test("generated files are up to date (run `pnpm --filter @badluck/museum generate`)", () => {
  for (const [path, contents] of generate()) {
    const onDisk = readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
    expect(onDisk === contents, path).toBe(true);
  }
});

test("each Raft bug is one small edit", () => {
  for (const { find, replace } of Object.values(raftBugs)) {
    expect(find).not.toBe(replace);
    expect(find.split("\n").length).toBeLessThanOrEqual(10);
  }
});

test.each(exhibits)(
  "the code shown for $slug is complete and does what the exhibit does",
  async ({ slug, broken, fixed, code, plan }) => {
    expect(code.broken).not.toBe(code.fixed);
    expect((await run(await variant(slug, "broken"), plan)).hash).toBe(
      (await run(broken, plan)).hash,
    );
    expect((await run(await variant(slug, "fixed"), plan)).hash).toBe(
      (await run(fixed, plan)).hash,
    );
  },
);
