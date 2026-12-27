import { describe, expect, test } from "vitest";
import { nameOf, pathOf, programOf } from "../src/model/program.ts";
import { decodeShare, encodeShare } from "../src/model/share.ts";

const own = {
  "exhibits/a/index.ts": `import { x as broken } from "./broken.ts";
import { x as fixed } from "./fixed.ts";`,
  "exhibits/a/broken.ts": `import type { M } from "./scenario.ts";`,
  "exhibits/a/fixed.ts": "",
  "exhibits/a/plan.ts": "",
  "exhibits/a/scenario.ts": `import type { Env } from "badluck";`,
};
const sharing = {
  "exhibits/b/index.ts": `import { raft as fixed } from "../../raft/raft.ts";
import { raft as broken } from "./broken.ts";`,
  "exhibits/b/broken.ts": `import { M } from "../../raft/scenario.ts";`,
  "exhibits/b/scenario.ts": `import {
  cluster,
} from "../../raft/scenario.ts";`,
  "raft/raft.ts": `import { M } from "./scenario.ts";`,
  "raft/scenario.ts": `import { rule } from "./rules.ts";`,
  "raft/rules.ts": `import { M } from "./scenario.ts";`,
};

describe("the files of an exhibit", () => {
  test("are its own ones, without what is not the program", () => {
    expect(programOf(own, "a")).toEqual({
      broken: "exhibits/a/broken.ts",
      fixed: "exhibits/a/fixed.ts",
      files: ["exhibits/a/broken.ts", "exhibits/a/fixed.ts", "exhibits/a/scenario.ts"],
    });
  });
  test("may be shared with other exhibits", () => {
    const { fixed, files } = programOf(sharing, "b");
    expect(fixed).toBe("raft/raft.ts");
    const names = files.map((path) => nameOf("b", path));
    expect(names).toEqual([
      "broken.ts",
      "raft/raft.ts",
      "scenario.ts",
      "raft/scenario.ts",
      "raft/rules.ts",
    ]);
    expect(names.map((name) => pathOf("b", name))).toEqual(files);
  });
});

test("a link can carry a shared file, but no path that leads elsewhere", async () => {
  const plan = { version: 1 as const, seed: 1, jitter: "calm" as const, ops: [], faults: [] };
  const link = (name: string) =>
    encodeShare({ exhibit: "b", variant: "fixed", plan, files: { [name]: "x" } }).then(decodeShare);
  expect((await link("raft/raft.ts")).files).toEqual({ "raft/raft.ts": "x" });
  for (const name of ["../a.ts", "/a.ts", "a//b.ts", "a/../b.ts", "a.js", "a/"]) {
    await expect(link(name)).rejects.toThrow("malformed");
  }
});
