import type { Env, Plan, Scenario } from "badluck";

type Msg =
  | { type: "write"; value: number }
  | { type: "copy"; value: number; n: number }
  | { type: "ack"; n: number }
  | { type: "done" };
type State = { value: number; acks: number; log: number };

/** Five replicas, heartbeats and disk writes: a dense, busy trace for tests and measurements. */
export const quorum: Scenario<Msg, number, null, State> = {
  name: "five-node-fixture",
  nodes: Object.fromEntries(["n1", "n2", "n3", "n4", "n5"].map((id) => [id, replica])),
  client: async (env, op) => {
    await env.request("n1", { type: "write", value: op.input }, { timeout: 120 });
    return null;
  },
  workload: (gen) => gen.ops({ count: 40, clients: ["alice", "bob"], input: (g) => g.int(0, 99) }),
  faults: { crash: { max: 2 }, pause: { max: 1 }, partition: { max: 1 }, drop: { max: 2 } },
  duration: 1000,
};

async function replica(env: Env<Msg, State>) {
  let value = 0;
  let log = 0;
  let n = 0;
  const waiting = new Map<number, { from: string; acks: number }>();
  const publish = () => env.observe({ value, acks: waiting.size, log });
  value = Number(((await env.disk.read("log")) ?? "").split("\n").at(-2) ?? 0);
  publish();
  env.onMessage(async (from, msg) => {
    if (msg.type === "write") {
      value = msg.value;
      n++;
      waiting.set(n, { from, acks: 0 });
      for (const peer of env.nodes) {
        if (peer !== env.id) env.send(peer, { type: "copy", value, n });
      }
    } else if (msg.type === "copy") {
      value = msg.value;
      log++;
      await env.disk.append("log", `${msg.value}\n`);
      await env.disk.fsync("log");
      env.send(from, { type: "ack", n: msg.n });
    } else if (msg.type === "ack") {
      const entry = waiting.get(msg.n);
      if (entry !== undefined && ++entry.acks === 2) {
        env.send(entry.from, { type: "done" });
        waiting.delete(msg.n);
      }
    }
    publish();
  });
  const beat = () => {
    env.log("alive");
    env.setTimer(40, beat);
  };
  beat();
}

/** Every kind of misfortune once, on one trace. */
export const allFaults: Plan = {
  version: 1,
  seed: 7,
  jitter: "calm",
  ops: Array.from({ length: 12 }, (_, i) => ({
    id: `op${i + 1}`,
    client: i % 3 === 0 ? "bob" : "alice",
    at: 10 + i * 45,
    input: i + 1,
  })),
  faults: [
    { id: "crash1", kind: "crash", node: "n2", at: 100, restartAfter: 60, disk: "lose-unsynced" },
    { id: "pause1", kind: "pause", node: "n3", at: 150, duration: 80 },
    {
      id: "partition1",
      kind: "partition",
      at: 260,
      duration: 100,
      groups: [
        ["n1", "n2"],
        ["n3", "n4", "n5"],
      ],
    },
    { id: "clock1", kind: "clock", node: "n4", at: 300, jump: -40 },
    { id: "drop1", kind: "drop", message: "n1>n5#copy#0" },
    { id: "delay1", kind: "delay", message: "n1>n4#copy#0", by: 30 },
    { id: "duplicate1", kind: "duplicate", message: "n1>n3#copy#0", by: 12 },
  ],
};
