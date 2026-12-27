import type { Env, Scenario } from "badluck";

/** A message in the log, with the epoch of the leader that added it. */
export type Entry = { epoch: number; text: string };

export type Message =
  // client to broker
  | { type: "produce"; text: string }
  | { type: "acknowledged" }
  | { type: "not-leader" }
  // follower to leader; `offset` is the length of the follower's log
  | { type: "fetch"; epoch: number; offset: number }
  | { type: "entries"; epoch: number; offset: number; entries: Entry[]; highWatermark: number }
  // where do entries of epoch `of` end? (`epoch` is always the epoch of the sender)
  | { type: "epoch-end?"; epoch: number; of: number }
  | { type: "epoch-end"; epoch: number; of: number; offset: number }
  // broker to controller, and the answer
  | { type: "alive"; incarnation: number }
  | { type: "leadership"; epoch: number; leader: string };

export type State =
  | { role: "controller"; epoch: number; leader: string }
  | {
      role: "leader" | "follower" | "starting";
      epoch: number;
      log: Entry[];
      /** Entries before this offset are known to be on both brokers. */
      highWatermark: number;
    };

type Program = (env: Env<Message, State>) => Promise<void>;

/** Two brokers with a copy of one log each, and a controller that decides who leads. */
export function scenario(system: {
  broker: Program;
  controller: Program;
}): Scenario<Message, string, null, State> {
  return {
    name: "truncate-to-high-watermark",
    description: "A replicated log that acknowledges messages once both brokers have them.",
    nodes: { broker1: system.broker, broker2: system.broker, controller: system.controller },

    client: async (env, op) => {
      let to = "broker1";
      for (;;) {
        const msg: Message = { type: "produce", text: op.input };
        const reply = await env.request(to, msg, { timeout: 200 });
        if (reply.type === "acknowledged") return null;
        // It was not the leader and did nothing with the message, so trying again is safe.
        to = to === "broker1" ? "broker2" : "broker1";
        await env.sleep(10);
      }
    },
    workload: (gen) =>
      gen.ops({ count: 6, clients: ["alice", "bob"], input: (_gen, i) => `m${i + 1}` }),

    // Processes die, but the machines keep running: nothing written to a file is lost.
    faults: {
      crash: { max: 3, restartAfter: [5, 150], disk: ["keep"] },
      pause: { max: 1, duration: [20, 150] },
    },
    duration: 800,

    invariants: {
      "acknowledged messages are kept": ({ nodes, history }) => {
        const states = [nodes.broker1!.state, nodes.broker2!.state];
        let leader: Exclude<State, { role: "controller" }> | null = null;
        for (const state of states) {
          if (state?.role === "leader" && state.epoch > (leader?.epoch ?? 0)) leader = state;
        }
        if (leader === null) return true;
        const texts = leader.log.map((entry) => entry.text);
        const lost = history.find((h) => h.status === "ok" && !texts.includes(`${h.input}`));
        return (
          lost === undefined ||
          `${lost.input} was acknowledged, but the leader of epoch ${leader.epoch} does not have it`
        );
      },
    },
  };
}
