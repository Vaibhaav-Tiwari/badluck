import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { DiskImage } from "../src/disk-image.ts";
import type { CrashDisk, DiskOp } from "../src/types.ts";

/** Runs operations to completion one after another. */
function disk(...ops: DiskOp[]): DiskImage {
  const image = new DiskImage();
  for (const op of ops) image.complete(image.begin(op));
  return image;
}
const read = (image: DiskImage, path: string) => image.begin({ op: "read", path }).result;
const write = (path: string, data: string): DiskOp => ({ op: "write", path, data });
const append = (path: string, data: string): DiskOp => ({ op: "append", path, data });
const fsync = (path: string): DiskOp => ({ op: "fsync", path });
const rename = (path: string, to: string): DiskOp => ({ op: "rename", path, to });
const remove = (path: string): DiskOp => ({ op: "remove", path });
const syncDir: DiskOp = { op: "syncDir" };

/** What `path` can contain after a crash, over many seeds. */
function outcomes(mode: CrashDisk, path: string, ...ops: DiskOp[]): Set<unknown> {
  const seen = new Set<unknown>();
  for (let seed = 0; seed < 300; seed++) {
    const image = disk(...ops);
    image.crash(mode, seed);
    seen.add(read(image, path));
  }
  return seen;
}

describe("contents", () => {
  test("unsynced data is readable, then lost in a lose-unsynced crash", () => {
    const image = disk(write("f", "old"), fsync("f"), append("f", "+new"));
    expect(read(image, "f")).toBe("old+new");
    image.crash("lose-unsynced", 1);
    expect(read(image, "f")).toBe("old");
  });

  test("keep loses nothing, but does not make data durable either", () => {
    const image = disk(write("f", "a"), fsync("f"), append("f", "b"));
    image.crash("keep", 1);
    expect(read(image, "f")).toBe("ab");
    image.crash("lose-unsynced", 1);
    expect(read(image, "f")).toBe("a");
  });

  test("a torn append leaves any prefix of the unsynced bytes", () => {
    expect(outcomes("torn", "f", append("f", "ab"), fsync("f"), append("f", "cd"))).toEqual(
      new Set(["ab", "abc", "abcd"]),
    );
  });

  test("torn appends survive in order: no later one without the earlier ones", () => {
    const ops = [append("f", "a"), fsync("f"), append("f", "b"), append("f", "c")];
    expect(outcomes("torn", "f", ...ops)).toEqual(new Set(["a", "ab", "abc"]));
  });

  test("overwriting in place can lose the old contents in a torn crash", () => {
    const seen = outcomes("torn", "f", write("f", "old"), fsync("f"), write("f", "xy"));
    expect(seen).toEqual(new Set(["old", "", "x", "xy"]));
  });

  test("fsync covers what was written before it started, not while it ran", () => {
    const image = disk(append("f", "a"));
    const sync = image.begin(fsync("f"));
    image.begin(append("f", "b"));
    image.complete(sync);
    image.crash("lose-unsynced", 1);
    expect(read(image, "f")).toBe("a");
  });

  test("an fsync still running at the crash has made nothing durable", () => {
    const image = disk(append("f", "a"), fsync("f"), append("f", "b"));
    image.begin(fsync("f"));
    image.crash("lose-unsynced", 1);
    expect(read(image, "f")).toBe("a");
  });
});

describe("directory", () => {
  test("a rename is not durable without syncDir", () => {
    const ops = [
      write("f", "old"),
      fsync("f"),
      write("tmp", "new"),
      fsync("tmp"),
      rename("tmp", "f"),
    ];
    const image = disk(...ops);
    expect(read(image, "f")).toBe("new");
    expect(read(image, "tmp")).toBe(null);
    image.crash("lose-unsynced", 1);
    expect(read(image, "f")).toBe("old");
    expect(read(image, "tmp")).toBe("new");

    expect(outcomes("lose-unsynced", "f", ...ops, syncDir)).toEqual(new Set(["new"]));
    // A torn crash may or may not have written the directory, but never half of a rename.
    expect(outcomes("torn", "f", ...ops)).toEqual(new Set(["old", "new"]));
  });

  test("renaming a file that was never synced can leave it empty", () => {
    const ops = [write("f", "old"), fsync("f"), write("tmp", "new"), rename("tmp", "f"), syncDir];
    expect(outcomes("lose-unsynced", "f", ...ops)).toEqual(new Set([""]));
  });

  test("a new file that was never synced is gone", () => {
    expect(outcomes("lose-unsynced", "f", write("f", "x"))).toEqual(new Set([null]));
  });

  test("a removal is not durable without syncDir", () => {
    const ops = [write("f", "x"), fsync("f"), remove("f")];
    expect(outcomes("lose-unsynced", "f", ...ops)).toEqual(new Set(["x"]));
    expect(outcomes("lose-unsynced", "f", ...ops, syncDir)).toEqual(new Set([null]));
  });

  test("syncDir covers what was done before it started, not while it ran", () => {
    const image = disk(write("f", "x"), fsync("f"));
    const sync = image.begin(syncDir);
    image.begin(remove("f"));
    image.complete(sync);
    image.crash("lose-unsynced", 1);
    expect(read(image, "f")).toBe("x");
  });

  test("list is sorted; missing files are errors for rename and fsync only", () => {
    const image = disk(write("b", ""), write("a", ""), remove("nope"));
    expect(image.begin({ op: "list" }).result).toEqual(["a", "b"]);
    expect(image.begin(rename("nope", "x")).error).toMatch(/no such file/);
    expect(image.begin(fsync("nope")).error).toMatch(/no such file/);
    expect(read(image, "nope")).toBe(null);
  });
});

test("property: fsync'd data survives any crash, under some name, if only appended to since", async () => {
  const path = fc.constantFrom("a", "b", "c");
  // Unique contents, so that a file can be recognised after renames.
  const step = fc.oneof(
    fc.record({ op: fc.constant("append" as const), path }),
    fc.record({ op: fc.constant("fsync" as const), path }),
    fc.record({ op: fc.constant("rename" as const), path, to: path }),
    fc.constant({ op: "syncDir" as const }),
    fc.record({
      op: fc.constant("crash" as const),
      mode: fc.constantFrom("keep", "torn", "lose-unsynced"),
    }),
  );
  await fc.assert(
    fc.property(fc.array(step, { maxLength: 40 }), fc.nat(), (steps, seed) => {
      const image = new DiskImage();
      let synced = new Set<string>();
      let n = 0;
      for (const s of steps) {
        if (s.op === "crash") {
          image.crash(s.mode as CrashDisk, seed + n++);
          const files = image.files().map((file) => file.current ?? "");
          for (const data of synced) {
            expect(files.some((file) => file.startsWith(data))).toBe(true);
          }
          continue;
        }
        const op: DiskOp = s.op === "append" ? { ...s, data: `<${n++}>` } : s;
        if (op.op === "rename" && op.path !== op.to) {
          // Overwriting another file deliberately discards it.
          const victim = read(image, op.to);
          if (typeof victim === "string") {
            synced = new Set([...synced].filter((data) => !victim.startsWith(data)));
          }
        }
        const pending = image.begin(op);
        image.complete(pending);
        if (op.op === "fsync" && pending.error === null) synced.add(read(image, op.path) as string);
      }
    }),
    { numRuns: 2000 },
  );
});
