import { type Env, type Json, models, type Scenario } from "badluck";

/** Decides which of two writes is newer: the higher time, or the higher node name if equal. */
export type Stamp = { time: number; node: string };
export type Stamped = { stamp: Stamp; value: string | null };

export type Message =
  // between replicas
  | { type: "store"; round: number; copy: Stamped }
  | { type: "stored"; round: number }
  | { type: "query"; round: number }
  | { type: "copy"; round: number; copy: Stamped }
  // from and to clients
  | { type: "write"; value: string }
  | { type: "written" }
  | { type: "read" }
  | { type: "value"; value: string | null };

export type State = Stamped;

export type Input = { type: "write"; at: string; value: string } | { type: "read"; at: string };
export type Output = Json;

/** Three replicas of one value. Clients read and write through any of them. */
export function scenario(
  replica: (env: Env<Message, State>) => void,
): Scenario<Message, Input, Output, State> {
  return {
    name: "last-write-wins",
    description: "One value on three machines whose clocks may disagree.",
    nodes: { a: replica, b: replica, c: replica },

    client: async (env, { input }) => {
      const msg: Message =
        input.type === "write" ? { type: "write", value: input.value } : { type: "read" };
      const reply = await env.request(input.at, msg, { timeout: 300 });
      return reply.type === "value" ? reply.value : null;
    },
    workload: (gen) =>
      gen.ops<Input>({
        count: 10,
        clients: ["alice", "bob", "carol"],
        input: (gen, i) => {
          const at = gen.pick(["a", "b", "c"]);
          return gen.bool() ? { type: "write", at, value: `v${i + 1}` } : { type: "read", at };
        },
      }),

    faults: {
      clock: { max: 2, jump: [-200, 200] },
      partition: { max: 1, duration: [20, 200] },
      pause: { max: 1, duration: [20, 200] },
    },
    duration: 1000,
    model: models.register(),
  };
}
