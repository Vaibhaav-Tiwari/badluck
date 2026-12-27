import type { Env, Scenario } from "badluck";

type Message = { type: "add"; entry: string } | { type: "added" };

const base: Scenario<Message, string, null, string[]> = {
  name: "ledger",
  nodes: { db },
  client: async (env, op) => {
    await env.request("db", { type: "add", entry: op.input }, { timeout: 100 });
    return null;
  },
  workload: (gen) => gen.ops({ count: 5, clients: ["alice", "bob"], input: (_, i) => `e${i}` }),
  faults: { crash: { max: 2, restartAfter: [5, 50] } },
  duration: 300,
  invariants: {
    "confirmed entries stay": ({ nodes, history }) => {
      const state = nodes.db!.state;
      const lost = history.find((h) => h.status === "ok" && !state?.includes(`${h.input}`));
      return state === null || lost === undefined || `${lost.input} is gone`;
    },
  },
};

async function db(env: Env<Message, string[]>) {
  // A record cut short by a crash has no closing bracket and is skipped.
  const log = (await env.disk.read("wal")) ?? "";
  const entries = [...log.matchAll(/\[(\w+)\]/g)].map((match) => match[1]!);
  env.observe(entries);
  env.onMessage(async (from, msg) => {
    if (msg.type !== "add") return;
    await env.disk.append("wal", `[${msg.entry}]`);
    if (process.env.FIXED) await env.disk.fsync("wal");
    entries.push(msg.entry);
    env.observe(entries);
    env.send(from, { type: "added" });
  });
}

export default base;
