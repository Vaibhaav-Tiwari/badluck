import { type Env, type Json, models, type Scenario } from "badluck";

/** A value and its place in the order of writes. Higher labels are newer. */
export type Labelled = { label: number; value: string | null };

export type Message =
  // between processors
  | { type: "store"; round: number; latest: Labelled }
  | { type: "stored"; round: number }
  | { type: "query"; round: number }
  | { type: "latest"; round: number; latest: Labelled }
  // from and to clients
  | { type: "write"; value: string }
  | { type: "written" }
  | { type: "read" }
  | { type: "value"; value: string | null };

export type State = Labelled;

export type Input = { type: "write"; value: string } | { type: "read"; at: string };
export type Output = Json;

/** Three processors keep copies of one value. Only processor `a` writes, all of them read. */
export function scenario(
  processor: (env: Env<Message, State>) => void,
): Scenario<Message, Input, Output, State> {
  return {
    name: "read-without-write-back",
    description: "One value on three machines. Reads and writes each ask a majority.",
    nodes: { a: processor, b: processor, c: processor },

    client: async (env, { input }) => {
      const [to, msg]: [string, Message] =
        input.type === "write"
          ? ["a", { type: "write", value: input.value }]
          : [input.at, { type: "read" }];
      const reply = await env.request(to, msg, { timeout: 300 });
      return reply.type === "value" ? reply.value : null;
    },
    workload: (gen) =>
      gen.ops<Input>({
        count: 10,
        clients: ["alice", "bob", "carol"],
        input: (gen, i) =>
          gen.bool(0.3)
            ? { type: "write", value: `v${i + 1}` }
            : { type: "read", at: gen.pick(["a", "b", "c"]) },
      }),

    // The algorithm tolerates machines that stop for good, as long as a majority remains.
    faults: {
      crash: { max: 1, restartAfter: null },
      partition: { max: 2, duration: [20, 200] },
      pause: { max: 1, duration: [20, 200] },
    },
    duration: 600,
    network: { base: 5, jitter: 30 },
    model: models.register(),
  };
}
