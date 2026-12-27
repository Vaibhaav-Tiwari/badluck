import { type AnyScenario, type Env, type Json, models, type Scenario } from "../src/index.ts";

type Numbered = { type: "step"; n: number };

/** Relays numbers from one node to another and hopes that they arrive in order. */
export const reorder: Scenario<Numbered, number, null, { seen: number[] }> = {
  name: "reorder",
  nodes: {
    from: (env) => env.onMessage((_, msg) => env.send("to", msg)),
    to: (env) => {
      const seen: number[] = [];
      env.onMessage((_, msg) => {
        seen.push(msg.n);
        env.observe({ seen });
      });
    },
  },
  client: async (env, op) => {
    env.send("from", { type: "step", n: op.input });
    return null;
  },
  workload: (gen) =>
    gen
      .ops({ count: 6, clients: ["alice", "bob"], window: [0, 100], input: () => 0 })
      .map((op, i) => ({ ...op, input: i + 1 })),
  faults: { delay: { max: 2, by: [0, 40] }, pause: { max: 1 } },
  duration: 200,
  network: { base: 5, jitter: 30 },
  invariants: {
    "in order": ({ nodes }) => {
      const seen = nodes.to?.state?.seen ?? [];
      return seen.every((n, i) => i === 0 || seen[i - 1]! <= n) || `saw ${seen.join()}`;
    },
  },
};

/** Counts requests without noticing that it has seen one before. */
export const double: Scenario<{ type: "add"; op: string }, null, null, Json> = {
  name: "double",
  nodes: {
    counter: (env) => {
      let count = 0;
      env.onMessage(() => env.observe(++count));
    },
  },
  client: async (env, op) => {
    env.send("counter", { type: "add", op: op.id });
    return null;
  },
  workload: (gen) => gen.ops({ count: 5, clients: ["alice"], input: () => null }),
  faults: { drop: { max: 2 }, clock: { max: 1, jump: [-50, 50] } },
  duration: 200,
  network: { base: 5, jitter: 5, duplicate: 0.1 },
  invariants: {
    "counts once": ({ nodes, history }) =>
      Number(nodes.counter?.state ?? 0) <= history.length || "more than there were requests",
  },
};

/** Sends once and never checks that it arrived. */
export const lossy: Scenario<{ type: "note" }, null, null, Json> = {
  name: "lossy",
  nodes: {
    desk: (env) => {
      let notes = 0;
      env.onMessage(() => env.observe(++notes));
    },
  },
  client: async (env) => {
    env.send("desk", { type: "note" });
    return null;
  },
  workload: (gen) => gen.ops({ count: 4, clients: ["alice"], input: () => null }),
  faults: { partition: { max: 1 }, pause: { max: 1 } },
  duration: 200,
  network: { base: 5, jitter: 5, loss: 0.2 },
  eventually: {
    "nothing is lost": ({ nodes, history }) =>
      Number(nodes.desk?.state ?? 0) >= history.length || "a note is missing",
  },
};

type RegisterOp = models.RegisterInput & { node: string };
/** Two copies of a register. Writes go to both, reads to one, and nobody waits. */
export const stale: Scenario<Json, RegisterOp, Json, Json> = {
  name: "stale",
  nodes: Object.fromEntries(["a", "b"].map((id) => [id, copyOfRegister])),
  client: (env, { input }) => env.request(input.node, input, { timeout: 80 }),
  workload: (gen) =>
    gen.ops({
      count: 8,
      clients: ["alice", "bob"],
      input: (g, i): RegisterOp => {
        const node = g.pick(["a", "b"]);
        return g.bool() ? { type: "read", node } : { type: "write", value: i + 1, node };
      },
    }),
  faults: { crash: { max: 1 }, delay: { max: 1, by: [0, 50] } },
  duration: 300,
  network: { base: 5, jitter: 20 },
  model: models.register(),
};

function copyOfRegister(env: Env<Json, Json>) {
  let value: Json = null;
  env.onMessage((from, msg) => {
    const { type, value: written } = msg as { type: string; value: Json };
    if (type !== "read") value = written;
    if (type === "write") {
      for (const node of env.nodes) {
        if (node !== env.id) env.send(node, { type: "copy", value });
      }
    }
    if (type !== "copy") env.send(from, value);
  });
}

/** Confirms entries that are not on the disk yet. */
export const wal: Scenario<{ type: string; entry?: string }, string, null, string[]> = {
  name: "wal",
  nodes: {
    db: async (env) => {
      const entries = ((await env.disk.read("wal")) ?? "").split(";").filter(Boolean);
      env.observe(entries);
      env.onMessage(async (from, msg) => {
        await env.disk.append("wal", `${msg.entry};`);
        entries.push(msg.entry!);
        env.observe(entries);
        env.send(from, { type: "added" });
      });
    },
  },
  client: async (env, op) => {
    await env.request("db", { type: "add", entry: op.input }, { timeout: 100 });
    return null;
  },
  workload: (gen) => gen.ops({ count: 5, clients: ["alice"], input: (_, i) => `e${i}` }),
  faults: {
    crash: { max: 2, restartAfter: [5, 50] },
    pause: { max: 1 },
    clock: { max: 1, jump: [-10, 10] },
  },
  duration: 300,
  invariants: {
    "confirmed entries stay": ({ nodes, history }) => {
      const state = nodes.db!.state;
      const lost = history.find((h) => h.status === "ok" && !state?.includes(`${h.input}`));
      return state === null || lost === undefined || `${lost.input} is gone`;
    },
  },
};

export const bugs: readonly AnyScenario[] = [reorder, double, lossy, stale, wal];
