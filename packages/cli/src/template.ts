/** What `badluck init` writes: small, and with a bug to find. */
export const template = `import type { Env, Scenario } from "badluck";

// A counter that survives crashes, or so it seems. Try: badluck run counter.scenario.ts
type Message = { type: "add" } | { type: "count"; value: number };
type State = { count: number };

async function counter(env: Env<Message, State>) {
  // This runs at boot and after each restart. Variables are the memory of the node.
  // The file has one "+" for each addition.
  let count = ((await env.disk.read("additions")) ?? "").length;
  env.observe({ count });

  env.onMessage(async (from, msg) => {
    if (msg.type !== "add") return;
    await env.disk.append("additions", "+");
    // The bug: until it is synced, the file may lose its end when the power fails. The fix:
    // await env.disk.fsync("additions");
    count++;
    env.observe({ count });
    env.send(from, { type: "count", value: count });
  });
}

const scenario: Scenario<Message, null, number, State> = {
  name: "counter",
  nodes: { server: counter },

  // What one client operation does. A timeout means that nobody knows whether it took effect.
  client: async (env) => {
    const reply = await env.request("server", { type: "add" }, { timeout: 100 });
    return reply.type === "count" ? reply.value : 0;
  },
  workload: (gen) => gen.ops({ count: 5, clients: ["alice", "bob"], input: () => null }),

  // The bad luck to try: up to two crashes, and messages that take 5 to 25 ms.
  faults: { crash: { max: 2, restartAfter: [5, 50] } },
  network: { base: 5, jitter: 20 },
  duration: 300,

  // Checked after every event.
  invariants: {
    "confirmed additions are counted": ({ nodes, history }) => {
      const state = nodes.server!.state;
      if (state === null) return true; // It is down, or still reading its file.
      const confirmed = history.filter((op) => op.status === "ok").length;
      return state.count >= confirmed || \`\${confirmed} confirmed, but the count is \${state.count}\`;
    },
  },
};

export default scenario;
`;
