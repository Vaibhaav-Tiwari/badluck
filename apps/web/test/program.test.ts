import { exhibits } from "@badluck/museum";
import { describe, expect, test } from "vitest";
import { filesOf, sourcesOf } from "../src/model/program.ts";
import { decodeShare, encodeShare } from "../src/model/share.ts";

describe("the files of an exhibit", () => {
  const named = (slug: string) => exhibits.find((exhibit) => exhibit.slug === slug)!;
  const own = named("wal-ack-before-fsync");
  const sharing = named("raft-stale-read");

  test("have the same names everywhere, and those of several exhibits come last", () => {
    expect(Object.keys(filesOf(own))).toEqual(["broken.ts", "fixed.ts", "scenario.ts"]);
    const names = ["broken.ts", "fixed.ts", "scenario.ts", "raft/scenario.ts", "raft/rules.ts"];
    expect(Object.keys(filesOf(sharing))).toEqual(names);
  });
  test("do not tell visitors to leave them alone", () => {
    for (const exhibit of exhibits) {
      for (const { text } of Object.values(filesOf(exhibit))) expect(text).not.toMatch(/Generated/);
    }
  });
  test("are found where the others import them from, after a change too", () => {
    const sources = sourcesOf(sharing, { "raft/rules.ts": "changed", "mine.ts": "new" });
    expect(sources["raft/rules.ts"]).toBe("changed");
    expect(sources["raft/scenario.ts"]).toBe(sharing.code.shared!["raft/scenario.ts"]);
    expect(sources["exhibits/raft-stale-read/mine.ts"]).toBe("new");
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
