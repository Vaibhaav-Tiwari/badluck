import type { Env, Scenario } from "badluck";

// A "likes" counter without a leader. Every replica counts its own likes in its own slot, tells
// the others all slots it knows, and keeps the larger value of each. The total is their sum.
type Slots = Record<string, number>;
type Message = { type: "like" } | { type: "ok" } | { type: "gossip"; slots: Slots };
type State = { slots: Slots; total: number };

async function replica(env: Env<Message, State>) {
  const slots: Slots = JSON.parse((await env.disk.read("slots")) ?? "{}");
  const publish = () =>
    env.observe({ slots, total: Object.values(slots).reduce((a, b) => a + b, 0) });
  const gossip = () => {
    for (const peer of env.nodes) if (peer !== env.id) env.send(peer, { type: "gossip", slots });
  };

  let saving = Promise.resolve();
  const save = () => {
    saving = saving.then(async () => {
      await env.disk.write("slots.new", JSON.stringify(slots));
      await env.disk.fsync("slots.new");
      await env.disk.rename("slots.new", "slots");
      await env.disk.syncDir();
    });
    return saving;
  };

  publish();
  env.onMessage(async (from, msg) => {
    if (msg.type === "like") {
      slots[env.id] = (slots[env.id] ?? 0) + 1;
      publish();
      gossip();
      // The bug: this node may forget the like. The other one still has it, so where is the harm?
      env.send(from, { type: "ok" });
      await save();
    } else if (msg.type === "gossip") {
      for (const [id, n] of Object.entries(msg.slots)) slots[id] = Math.max(slots[id] ?? 0, n);
      publish();
    }
  });

  for (;;) {
    await env.sleep(50);
    gossip();
  }
}

export const likes: Scenario<Message, string, null, State> = {
  name: "likes",
  nodes: { a: replica, b: replica },

  client: async (env, op) => {
    await env.request(op.input, { type: "like" }, { timeout: 100 });
    return null;
  },
  workload: (gen) =>
    gen.ops({ count: 8, clients: ["ann", "ben"], input: (gen) => gen.pick(["a", "b"]) }),

  faults: { crash: { max: 2, restartAfter: [0, 40] }, drop: { max: 2 }, partition: { max: 1 } },
  duration: 500,

  // Checked at the end, after all faults are over and the replicas had time to talk.
  eventually: {
    "every confirmed like is counted": ({ nodes, history }) => {
      const confirmed = history.filter((op) => op.status === "ok").length;
      const short = Object.entries(nodes).find(([, { state }]) => (state?.total ?? 0) < confirmed);
      return !short || `${confirmed} confirmed, but ${short[0]} counts ${short[1].state?.total}`;
    },
  },
};
