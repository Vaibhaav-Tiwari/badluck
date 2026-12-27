import type { Env, Scenario } from "badluck";

export type Message = { type: "save"; theme: string } | { type: "saved" };
export type State = { file: string | null };

/** One machine with a settings file, a client that changes it, and power failures. */
export function scenario(
  settings: (env: Env<Message, State>) => Promise<void>,
): Scenario<Message, string, null, State> {
  return {
    name: "rename-without-fsync",
    description: "A settings file that is replaced as a whole on every change.",
    nodes: { laptop: settings },

    client: async (env, op) => {
      await env.request("laptop", { type: "save", theme: op.input }, { timeout: 100 });
      return null;
    },
    workload: (gen) =>
      gen.ops({ count: 5, clients: ["alice"], input: (_gen, i) => `theme${i + 1}` }),

    faults: { crash: { max: 2, restartAfter: [5, 50] } },
    duration: 300,

    invariants: {
      "saved settings survive": ({ nodes, history }) => {
        const state = nodes.laptop!.state;
        if (state === null) return true; // down, or still reading its file
        const saved = history.filter((h) => h.status === "ok");
        if (saved.length === 0 && state.file === null) return true;
        if (state.file === null) return "the settings file is missing";
        const current = history.find((h) => state.file === JSON.stringify({ theme: h.input }));
        if (current === undefined) return `the settings file is damaged: "${state.file}"`;
        // Saving started only after the current contents had been confirmed, and was confirmed.
        const later = saved.find((h) => current.end !== null && h.start > current.end);
        return (
          later === undefined ||
          `${later.input} was saved, but the file is back to ${current.input}`
        );
      },
    },
  };
}
