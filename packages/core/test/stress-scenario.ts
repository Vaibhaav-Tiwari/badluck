import type { Env, Scenario } from "../src/index.ts";

type Msg =
  | { type: "put"; key: string; value: number }
  | { type: "copy"; key: string; value: number; n: number }
  | { type: "ack"; ok: boolean };
type State = { data: Record<string, number>; pings: number; leader: boolean };

/**
 * A sloppy replicated store that touches every feature of the engine. It makes no sense as a
 * system; it exists so that any nondeterminism has many ways to show.
 */
export const stress: Scenario<Msg, { key: string; value: number }, boolean, State> = {
  name: "stress",
  nodes: Object.fromEntries(["n1", "n2", "n3", "n4"].map((id) => [id, storeNode])),
  client: async (env, op) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const node = env.nodes[Math.floor(env.random() * env.nodes.length)]!;
      const reply = await env
        .request<{ ok: boolean }>(node, { type: "put", ...op.input }, { timeout: 60 })
        .catch(() => null);
      if (reply !== null) return reply.ok;
      await env.sleep(5);
    }
    return env.request<boolean>("n1", { type: "put", ...op.input }, { timeout: 100 });
  },
  workload: (gen) =>
    gen.ops({
      count: 8,
      clients: ["alice", "bob"],
      input: (g) => ({ key: g.pick(["x", "y"]), value: g.int(0, 99) }),
    }),
  faults: {
    crash: { max: 3 },
    pause: { max: 2 },
    partition: { max: 2, oneWay: true },
    clock: { max: 2, jump: [-100, 100], drift: [-0.1, 0.1] },
    drop: { max: 3 },
    delay: { max: 3, by: [0, 50] },
    duplicate: { max: 3 },
  },
  duration: 400,
  settle: 100,
  network: { base: 2, jitter: 15, loss: 0.05, duplicate: 0.05 },
};

async function storeNode(env: Env<Msg, State>) {
  const data: Record<string, number> = {};
  let pings = 0;
  const publish = () => env.observe({ data, pings, leader: env.random() < 0.3 });
  for (const line of ((await env.disk.read("log")) ?? "").split("\n")) {
    // A crash may tear a line, and the next one is then written right behind it: "x=8x=89".
    const [, key, value] = /^(\w+)=(\d+)$/.exec(line) ?? [];
    if (key && value) data[key] = Number(value);
  }
  env.log("recovered", { now: env.now(), up: env.monotonic(), files: await env.disk.list() });
  env.onMessage(async (from, msg) => {
    if (msg.type === "ack") return;
    data[msg.key] = msg.value;
    await env.disk.append("log", `${msg.key}=${msg.value}\n`);
    if (msg.type === "put") {
      for (const peer of env.nodes) {
        if (peer !== env.id) env.send(peer, { ...msg, type: "copy", n: pings });
      }
      if (env.random() < 0.7) await env.disk.fsync("log");
    }
    env.send(from, { type: "ack", ok: true });
    publish();
  });
  const compact = async () => {
    pings++;
    const lines = Object.entries(data).map(([key, value]) => `${key}=${value}\n`);
    await env.disk.write("tmp", lines.join(""));
    await env.disk.fsync("tmp");
    await env.disk.rename("tmp", "log");
    if (env.random() < 0.5) await env.disk.syncDir();
    env.setTimer(20 + env.random() * 30, compact);
    publish();
  };
  const compaction = env.setTimer(30, compact);
  if (env.random() < 0.1) compaction.cancel();
}
