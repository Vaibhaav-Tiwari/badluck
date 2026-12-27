import { describe, expect, test } from "vitest";
import { type CrashDisk, diskAt, type Fault, run } from "../src/index.ts";
import { type AnyEnv, events, logs, plan, sim } from "./helpers.ts";

const crash = (
  at: number,
  restartAfter: number | null = null,
  disk: CrashDisk = "keep",
  node = "a",
): Fault => ({ id: `crash${at}`, kind: "crash", node, at, restartAfter, disk });

test("a restart begins with fresh memory, the next incarnation, and is caused by the crash", async () => {
  const trace = await run(
    sim({
      nodes: {
        a: async (env) => {
          let memory = 0;
          for (;;) {
            env.log(`${env.incarnation}:${memory++}`);
            await env.sleep(10);
          }
        },
      },
    }),
    plan({ faults: [crash(15, 10), crash(40)] }),
  );
  expect(logs(trace)).toEqual([
    [0, "a", "0:0"],
    [10, "a", "0:1"],
    [25, "a", "1:0"],
    [35, "a", "1:1"],
  ]);
  const crashed = events(trace, "crash")[0]!;
  expect(events(trace, "boot")[1]).toMatchObject({ incarnation: 1, cause: crashed.id, t: 25 });
});

describe("dead incarnations are inert", () => {
  /** Runs `a`, crashes it at 10 without restart, and returns everything `a` did from then on. */
  async function afterDeath(a: (env: AnyEnv) => void | Promise<void>, b = (_env: AnyEnv) => {}) {
    const trace = await run(sim({ nodes: { a, b } }), plan({ faults: [crash(10)] }));
    expect(trace.violation).toBe(null);
    return trace.events.filter((e) => e.node === "a" && e.t >= 10).map((e) => e.kind);
  }

  test("a sleep or timer pending at the crash never finishes", async () => {
    let resumed = false;
    const kinds = await afterDeath(async (env) => {
      env.setTimer(20, () => {
        resumed = true;
      });
      try {
        await env.sleep(20);
      } finally {
        resumed = true;
      }
    });
    expect(kinds).toEqual(["crash"]);
    expect(resumed).toBe(false);
  });

  test.each(["read", "write", "fsync", "syncDir"] as const)(
    "a disk %s pending at the crash never finishes",
    async (op) => {
      let resumed = false;
      const trace = await run(
        sim({
          disk: { op: 4, sync: 4 },
          nodes: {
            a: async (env) => {
              await env.disk.write("f", "x"); // done at 4
              await env.sleep(4); // done at 8, so the next operation spans the crash
              await (op === "write" ? env.disk.write("f", "y") : env.disk[op]("f"));
              resumed = true;
            },
          },
        }),
        plan({ faults: [crash(10)] }),
      );
      expect(resumed).toBe(false);
      expect(trace.events.at(-2)?.kind).toBe("heal");
      expect(trace.events.filter((e) => e.t > 10 && e.node === "a")).toEqual([]);
    },
  );

  test("code resumed later by someone else's promise can do nothing, however it tries", async () => {
    // Module-level state is shared between nodes, which is how dead code can be woken at all.
    let wake!: () => void;
    const gate = new Promise<void>((resolve) => {
      wake = resolve;
    });
    let steps = 0;
    const kinds = await afterDeath(
      async (env) => {
        const timer = env.setTimer(50, () => env.log("timer"));
        await gate;
        for (let i = 0; i < 20; i++) {
          try {
            await Promise.resolve();
            env.send("b", { zombie: true });
            env.send("nobody", new Map());
            env.observe({ zombie: true });
            env.log("zombie");
            env.onMessage(() => env.log("zombie"));
            env.setTimer(1, () => env.log("zombie"));
            timer.cancel();
            void env.sleep(1).then(() => env.log("zombie"));
            void env.disk.write("f", "zombie").then(() => env.log("zombie"));
            void env.disk.fsync("nope").catch(() => env.log("zombie"));
            expect(env.now()).toBe(10);
            expect(env.monotonic()).toBe(10);
            env.random();
            steps++;
          } catch {
            // A zombie that swallows errors must be harmless too.
          }
        }
        throw new Error("a dead node's failure is not a violation");
      },
      (env) => {
        env.onMessage(() => env.log("heard a zombie"));
        env.setTimer(20, wake);
      },
    );
    expect(steps).toBe(20);
    expect(kinds).toEqual(["crash"]);
  });

  test("an awaited operation of a dead node stays pending, so its loop stops", async () => {
    let wake!: () => void;
    const gate = new Promise<void>((resolve) => {
      wake = resolve;
    });
    let loops = 0;
    await afterDeath(
      async (env) => {
        await gate;
        for (;;) {
          loops++;
          await env.disk.read("f");
        }
      },
      (env) => void env.setTimer(20, wake),
    );
    expect(loops).toBe(1);
  });

  test("the old incarnation cannot act through the new one", async () => {
    const envs: AnyEnv[] = [];
    const trace = await run(
      sim({
        nodes: {
          a: (env) => {
            envs.push(env);
            env.onMessage(() => env.log(`handled by ${env.incarnation}`));
            if (env.incarnation === 1) {
              envs[0]!.onMessage(() => env.log("stolen"));
              envs[0]!.send("a", {});
              env.send("a", {});
            }
          },
        },
      }),
      plan({ faults: [crash(10, 10)] }),
    );
    expect(logs(trace).map(([, , text]) => text)).toEqual(["handled by 1"]);
  });
});

test("messages sent before a crash are still delivered", async () => {
  const trace = await run(
    sim({
      nodes: {
        a: (env) => env.send("b", {}),
        b: (env) => env.onMessage(() => env.log("got it")),
      },
    }),
    plan({ faults: [crash(1)] }),
  );
  expect(logs(trace)).toEqual([[5, "b", "got it"]]);
});

test("a crash while paused discards the backlog and the restarted node is not paused", async () => {
  const trace = await run(
    sim({
      nodes: {
        a: (env) => {
          env.log(`boot ${env.incarnation}`);
          env.onMessage(() => env.log("message"));
          env.setTimer(12, () => env.log(`timer ${env.incarnation}`));
        },
        b: (env) => env.send("a", {}),
      },
    }),
    plan({
      faults: [{ id: "p", kind: "pause", node: "a", at: 2, duration: 60 }, crash(20, 10)],
    }),
  );
  expect(logs(trace)).toEqual([
    [0, "a", "boot 0"],
    [30, "a", "boot 1"],
    [42, "a", "timer 1"],
  ]);
  expect(events(trace, "drop").map((e) => e.reason)).toEqual(["down"]);
  expect(events(trace, "resume")).toEqual([]);
});

describe("disk", () => {
  const recoverAfter = async (
    disk: CrashDisk,
    before: (env: AnyEnv) => Promise<void>,
    seed = 1,
  ) => {
    let recovered: (string | null)[] = [];
    const trace = await run(
      sim({
        nodes: {
          a: async (env) => {
            if (env.incarnation === 0) await before(env);
            else recovered = [await env.disk.read("f"), await env.disk.read("tmp")];
          },
        },
      }),
      plan({ seed, faults: [crash(50, 10, disk)] }),
    );
    expect(trace.violation).toBe(null);
    return { recovered, trace };
  };

  test("fsync'd data survives, unsynced data does not", async () => {
    const { recovered } = await recoverAfter("lose-unsynced", async ({ disk }) => {
      await disk.append("f", "synced");
      await disk.fsync("f");
      await disk.append("f", "+lost");
    });
    expect(recovered[0]).toBe("synced");
  });

  test("a torn append keeps the synced part and some prefix of the rest", async () => {
    const seen = new Set<string | null | undefined>();
    for (let seed = 1; seed <= 60; seed++) {
      const { recovered } = await recoverAfter(
        "torn",
        async ({ disk }) => {
          await disk.append("f", "synced");
          await disk.fsync("f");
          await disk.append("f", "+xy");
        },
        seed,
      );
      seen.add(recovered[0]);
    }
    expect(seen).toEqual(new Set(["synced", "synced+", "synced+x", "synced+xy"]));
  });

  test("a rename needs syncDir to be durable", async () => {
    const replaceFile = async ({ disk }: AnyEnv) => {
      await disk.write("f", "old");
      await disk.fsync("f");
      await disk.write("tmp", "new");
      await disk.fsync("tmp");
      await disk.rename("tmp", "f");
    };
    expect((await recoverAfter("lose-unsynced", replaceFile)).recovered).toEqual(["old", "new"]);
    const synced = await recoverAfter("lose-unsynced", async (env) => {
      await replaceFile(env);
      await env.disk.syncDir();
    });
    expect(synced.recovered).toEqual(["new", null]);
  });

  test("operations take time, in order, and errors reject", async () => {
    const trace = await run(
      sim({
        disk: { op: 1, sync: 10 },
        nodes: {
          a: async (env) => {
            await env.disk.write("f", "x");
            env.log("written");
            await env.disk.fsync("f");
            env.log((await env.disk.list()).join());
            await env.disk.rename("nope", "f").catch((error) => env.log(error.message));
          },
        },
      }),
      plan(),
    );
    expect(logs(trace)).toEqual([
      [1, "a", "written"],
      [12, "a", "f"],
      [13, "a", "rename: no such file: nope"],
    ]);
    const start = events(trace, "disk")[0]!;
    expect(start).toMatchObject({ op: "write", path: "f", data: "x" });
    expect(events(trace, "disk-done")[0]?.cause).toBe(start.id);
  });

  test("an fsync completes in the kernel even if the process is paused", async () => {
    const trace = await run(
      sim({
        disk: { op: 1, sync: 10 },
        nodes: {
          a: async (env) => {
            if (env.incarnation === 1) return env.log(`${await env.disk.read("f")}`);
            await env.disk.write("f", "x");
            await env.disk.fsync("f");
            env.log("resumed");
          },
        },
      }),
      plan({
        faults: [
          { id: "p", kind: "pause", node: "a", at: 5, duration: 90 },
          crash(20, 5, "lose-unsynced"),
        ],
      }),
    );
    expect(logs(trace)).toEqual([[26, "a", "x"]]);
  });

  test("diskAt shows durable and buffered contents at any event", async () => {
    const { trace } = await recoverAfter("torn", async ({ disk }) => {
      await disk.write("f", "a");
      await disk.fsync("f");
      await disk.append("f", "b");
    });
    const starts = events(trace, "disk");
    expect(diskAt(trace, "a", starts[0]!.id)).toEqual([{ path: "f", current: "a", durable: null }]);
    expect(diskAt(trace, "a", starts[2]!.id)).toEqual([{ path: "f", current: "ab", durable: "a" }]);
    expect(diskAt(trace, "a", starts[0]!.id - 1)).toEqual([]);
  });
});
