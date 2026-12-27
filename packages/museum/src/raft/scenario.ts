import { type Env, type Json, models, type Scenario, type SequentialModel } from "badluck";
import { rules } from "./rules.ts";

export type Command =
  { type: "nothing" } | { type: "write"; value: string } | { type: "members"; members: string[] };

export type Entry = { term: number; command: Command };

/** What a client may ask for. */
export type Request =
  | { type: "write"; value: string }
  | { type: "read" }
  | { type: "add"; server: string }
  | { type: "remove"; server: string };

export type Message =
  | { type: "request-vote"; term: number; lastIndex: number; lastTerm: number }
  | { type: "vote"; term: number; granted: boolean }
  | {
      type: "append";
      term: number;
      round: number;
      previousIndex: number;
      previousTerm: number;
      entries: Entry[];
      commitIndex: number;
    }
  /** `index`: the last entry that was compared with the leader's log. */
  | { type: "appended"; term: number; round: number; ok: boolean; index: number }
  | Request
  | { type: "done" }
  | { type: "refused" }
  | { type: "value"; value: string | null }
  | { type: "not-leader"; leader: string | null };

export type State = {
  role: "follower" | "candidate" | "leader";
  term: number;
  votedFor: string | null;
  log: Entry[];
  commitIndex: number;
  value: string | null;
  members: readonly string[];
};

/** `at` is the server a client tries first. */
export type Input = Request & { at: string };

/** To clients, the cluster is one value. Membership changes are none of their business. */
const value = models.register();
const model: SequentialModel<Json, Input, Json> = {
  initial: value.initial,
  step: (state, input, outcome) =>
    input.type === "read" || input.type === "write" ? value.step(state, input, outcome) : { state },
};

/** What all Raft exhibits have in common. */
export function cluster(
  raft: (env: Env<Message, State>) => Promise<void>,
  servers: readonly string[],
  rest: Pick<
    Scenario<Message, Input>,
    "name" | "description" | "workload" | "faults" | "duration" | "network"
  >,
): Scenario<Message, Input, Json, State> {
  return {
    ...rest,
    nodes: Object.fromEntries(servers.map((server) => [server, raft])),
    client: async (env, { input }) => {
      const { at, ...msg } = input;
      let server = at;
      for (;;) {
        const reply = await env.request(server, msg, { timeout: 300 });
        if (reply.type === "value") return reply.value;
        if (reply.type !== "not-leader") return reply.type;
        // This server did nothing with the request, so it is safe to ask another one.
        const next = servers[(servers.indexOf(server) + 1) % servers.length]!;
        server = reply.leader ?? next;
        await env.sleep(20);
      }
    },
    settle: 1000,
    invariants: rules,
    eventually: {
      "somebody leads": ({ nodes }) =>
        Object.values(nodes).some(({ state }) => state?.role === "leader") || "nobody leads",
    },
    model,
  };
}
