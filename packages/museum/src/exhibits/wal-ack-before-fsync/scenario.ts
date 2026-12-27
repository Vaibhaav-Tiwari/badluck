import type { Env, Scenario } from "badluck";

export type Message = { type: "add"; entry: string } | { type: "added" };
export type State = { entries: string[] };

/** One server, two clients adding entries, and power failures. */
export function scenario(
  ledger: (env: Env<Message, State>) => Promise<void>,
): Scenario<Message, string, null, State> {
  return {
    name: "wal-ack-before-fsync",
    description: "A ledger that acknowledges entries once they are in its write-ahead log.",
    nodes: { db: ledger },

    client: async (env, op) => {
      await env.request("db", { type: "add", entry: op.input }, { timeout: 100 });
      return null;
    },
    workload: (gen) =>
      gen.ops({ count: 6, clients: ["alice", "bob"], input: (_gen, i) => `entry${i + 1}` }),

    faults: { crash: { max: 2, restartAfter: [5, 50] } },
    duration: 300,

    invariants: {
      "acknowledged entries are kept": ({ nodes, history }) => {
        const state = nodes.db!.state;
        if (state === null) return true; // down, or still reading its log
        const lost = history.find(
          (h) => h.status === "ok" && !state.entries.includes(`${h.input}`),
        );
        return (
          lost === undefined || `${lost.client} was told ${lost.input} is safe, but it is gone`
        );
      },
    },
  };
}
