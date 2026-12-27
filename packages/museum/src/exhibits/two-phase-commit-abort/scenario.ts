import type { Env, Scenario } from "badluck";

export type Verdict = "committed" | "aborted";

export type Message =
  | { type: "order"; tx: string } // client to coordinator
  | { type: "prepare"; tx: string }
  | { type: "vote"; tx: string; yes: boolean }
  | { type: "verdict"; tx: string; verdict: Verdict } // to participants and the client
  | { type: "inquire"; tx: string }; // participant to coordinator

/** What each transaction has come to on this machine. */
export type State = Record<string, "collecting votes" | "in doubt" | Verdict>;

type Program = (env: Env<Message, State>) => Promise<void>;

export const PARTICIPANTS = ["payment", "stock"];

/** An order takes money in one database and an item in another: both, or neither. */
export function scenario(system: {
  coordinator: Program;
  participant: Program;
}): Scenario<Message, string, Verdict, State> {
  return {
    name: "two-phase-commit-abort",
    description: "Transactions across two databases, with a coordinator.",
    nodes: {
      coordinator: system.coordinator,
      payment: system.participant,
      stock: system.participant,
    },

    client: async (env, op) => {
      const order: Message = { type: "order", tx: op.input };
      const reply = await env.request("coordinator", order, { timeout: 400 });
      return reply.type === "verdict" ? reply.verdict : "aborted";
    },
    workload: (gen) =>
      gen.ops({ count: 4, clients: ["alice", "bob"], input: (_gen, i) => `order${i + 1}` }),

    faults: {
      crash: { max: 2, restartAfter: [5, 200] },
      partition: { max: 1, duration: [20, 200] },
      pause: { max: 1, duration: [20, 200] },
    },
    duration: 600,
    settle: 300,

    invariants: {
      "every order happens completely or not at all": ({ nodes, history }) => {
        for (const { input } of history) {
          const tx = `${input}`;
          const committed = PARTICIPANTS.find((name) => nodes[name]!.state?.[tx] === "committed");
          const aborted = PARTICIPANTS.find((name) => nodes[name]!.state?.[tx] === "aborted");
          if (committed !== undefined && aborted !== undefined) {
            return `${tx}: ${committed} committed it, but ${aborted} aborted it`;
          }
        }
        return true;
      },
      "the client is told the truth": ({ nodes, history }) => {
        for (const { input, status, ...rest } of history) {
          if (status !== "ok" || !("output" in rest)) continue;
          const opposite = rest.output === "committed" ? "aborted" : "committed";
          const liar = PARTICIPANTS.find((name) => nodes[name]!.state?.[`${input}`] === opposite);
          if (liar !== undefined) {
            return `the client was told that ${input} is ${rest.output}, but ${liar} ${opposite} it`;
          }
        }
        return true;
      },
    },
    eventually: {
      "no order stays in doubt": ({ nodes }) => {
        const stuck = PARTICIPANTS.find((name) =>
          Object.values(nodes[name]!.state ?? {}).includes("in doubt"),
        );
        return stuck === undefined || `${stuck} never learned the outcome of an order`;
      },
    },
  };
}
