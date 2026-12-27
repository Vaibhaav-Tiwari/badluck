import type { Env, Scenario } from "badluck";

export type Message =
  // worker to lock service
  | { type: "acquire"; job: number }
  | { type: "granted"; job: number; lease: number }
  | { type: "release"; lease: number }
  // worker to storage; the token is what the broken version leaves out
  | { type: "read"; job: number; token?: number }
  | { type: "contents"; job: number; items: string[] }
  | { type: "write"; job: number; items: string[]; token?: number }
  | { type: "saved"; job: number }
  | { type: "refused"; job: number }
  // client to worker
  | { type: "add"; item: string }
  | { type: "result"; added: boolean };

export type State =
  | { role: "lock"; lease: number; holder: string | null; queue: string[] }
  | { role: "storage"; items: string[]; newest?: number }
  | { role: "worker"; jobs: Record<string, string> };

type Program = (env: Env<Message, State>) => void;

/** A lock service, a file in shared storage, and two workers that update the file. */
export function scenario(system: {
  lock: Program;
  storage: Program;
  worker: Program;
}): Scenario<Message, { worker: string; item: string }, boolean, State> {
  return {
    name: "lock-without-fencing",
    description: "Two workers read, change and write back one file, protected by a lease.",
    nodes: {
      lock: system.lock,
      storage: system.storage,
      worker1: system.worker,
      worker2: system.worker,
    },

    client: async (env, { input }) => {
      const reply = await env.request(input.worker, { type: "add", item: input.item });
      return reply.type === "result" && reply.added;
    },
    workload: (gen) =>
      gen.ops({
        count: 5,
        clients: ["alice", "bob"],
        input: (gen, i) => ({ worker: gen.pick(["worker1", "worker2"]), item: `item${i + 1}` }),
      }),

    faults: { pause: { max: 2, duration: [50, 300] } },
    duration: 600,

    invariants: {
      "confirmed items stay in the file": ({ nodes, history }) => {
        const file = nodes.storage!.state;
        if (file?.role !== "storage") return true;
        const lost = history.find(
          (h) =>
            h.status === "ok" &&
            h.output === true &&
            !file.items.includes((h.input as { item: string }).item),
        );
        if (lost === undefined) return true;
        const { item } = lost.input as { item: string };
        return `${lost.client} was told that ${item} was added, but another worker overwrote it`;
      },
    },
  };
}
