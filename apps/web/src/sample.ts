import type { Env, Scenario } from "badluck";

async function counter(env: Env) {
  let n = Number((await env.disk.read("n")) ?? 0);
  env.onMessage(async (from) => {
    const mine = ++n;
    await env.disk.write("n", String(mine));
    env.send(from, mine);
  });
}

export const scenario: Scenario = {
  name: "counter",
  nodes: { server: counter },
  client: (env) => env.request("server", "add"),
  workload: (gen) => gen.ops({ count: 5, clients: ["alice"], input: () => null }),
  faults: { crash: { max: 1 } },
  duration: 500,
  invariants: {
    "answers never repeat": ({ history }) => {
      const answers = history.flatMap((h) => (h.status === "ok" ? [h.output] : []));
      return new Set(answers).size === answers.length || "two requests got the same number";
    },
  },
};
