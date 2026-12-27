import type { Env, Scenario } from "badluck";

/** Proposal numbers are unique: every node uses its own share of them. */
export type Proposal = { number: number; value: string };

export type Message =
  // client to a node, and the answer
  | { type: "propose"; value: string }
  | { type: "chosen"; value: string }
  // phase 1
  | { type: "prepare"; number: number }
  | { type: "promise"; number: number; accepted: Proposal | null }
  // phase 2
  | { type: "accept"; proposal: Proposal }
  | { type: "accepted"; number: number };

export type State = {
  /** Highest number this node's proposer has used. */
  used: number;
  /** Proposals with a lower number must not be accepted any more. */
  promised: number;
  accepted: Proposal | null;
  /** What this node's proposer knows to be chosen. */
  chosen: string | null;
};

/** Three nodes agree on one value, once. Clients suggest different values at different nodes. */
export function scenario(
  node: (env: Env<Message, State>) => Promise<void>,
): Scenario<Message, { at: string; value: string }, string, State> {
  return {
    name: "paxos-forgotten-promise",
    description: "Single-decree Paxos. Every node is both proposer and acceptor.",
    nodes: { a: node, b: node, c: node },

    client: async (env, { input }) => {
      const msg: Message = { type: "propose", value: input.value };
      const reply = await env.request(input.at, msg, { timeout: 700 });
      return reply.type === "chosen" ? reply.value : "";
    },
    workload: (gen) =>
      gen.ops({
        count: 3,
        clients: ["alice", "bob"],
        window: [0, 40],
        input: (gen, i) => ({ at: gen.pick(["a", "b", "c"]), value: `v${i + 1}` }),
      }),

    faults: {
      window: [0, 120],
      crash: { max: 4, restartAfter: [1, 15] },
      partition: { max: 1, duration: [10, 60] },
      pause: { max: 1, duration: [10, 60] },
    },
    duration: 800,
    network: { base: 5, jitter: 40 },

    invariants: {
      "clients never learn different values": ({ history }) => {
        const answers = history.filter((h) => h.status === "ok");
        const other = answers.find((h) => h.output !== answers[0]!.output);
        if (other === undefined) return true;
        const first = answers[0]!;
        return (
          `${first.client} was told that ${first.output} was chosen, ` +
          `and ${other.client} that ${other.output} was`
        );
      },
    },
  };
}
