import type { Env } from "badluck";
import type { Message, Proposal, State } from "./scenario.ts";

const PATIENCE = 100; // ms until a proposer gives up on a proposal and tries a higher number

/** Proposer and acceptor in one. */
export async function node(env: Env<Message, State>) {
  const majority = Math.floor(env.nodes.length / 2) + 1;

  // Recovery: the last complete line of the journal.
  let { used, promised, accepted } = lastState((await env.disk.read("journal")) ?? "");
  let chosen: string | null = null;
  publish();

  function publish() {
    env.observe({ used, promised, accepted, chosen });
  }

  async function save() {
    publish();
    await env.disk.append("journal", `\n${JSON.stringify({ used, promised, accepted })}`);
    await env.disk.fsync("journal");
  }

  // Proposer ----------------------------------------------------------------------------------

  let clients: string[] = []; // to be told what was chosen
  let current: Proposal = { number: 0, value: "" };
  let promises = new Map<string, Proposal | null>();
  let acceptances = new Set<string>();

  async function propose(value: string) {
    const share = env.nodes.indexOf(env.id);
    while (chosen === null) {
      // The next number of this node's share that is higher than any it has seen.
      const round = Math.floor(Math.max(used, promised) / env.nodes.length) + 1;
      used = round * env.nodes.length + share;
      const number = used;
      current = { number, value };
      promises = new Map();
      acceptances = new Set();
      await save(); // or it might use the same number for another value after a restart
      for (const acceptor of env.nodes) env.send(acceptor, { type: "prepare", number });

      // Wait a random time, so that two proposers do not keep outbidding each other.
      await env.sleep(PATIENCE * (1 + env.random()));
    }
  }

  env.onMessage(async (from, msg) => {
    switch (msg.type) {
      case "propose":
        if (chosen !== null) return env.send(from, { type: "chosen", value: chosen });
        clients.push(from);
        return clients.length === 1 ? propose(msg.value) : undefined;

      case "promise": {
        if (current.number !== msg.number || promises.size >= majority) return;
        promises.set(from, msg.accepted);
        if (promises.size < majority) return;
        // If anything has been accepted, it may already be chosen: propose that, not our own.
        let highest: Proposal | null = null;
        for (const earlier of promises.values()) {
          if (earlier !== null && earlier.number > (highest?.number ?? 0)) highest = earlier;
        }
        current.value = highest?.value ?? current.value;
        for (const acceptor of env.nodes) {
          env.send(acceptor, { type: "accept", proposal: current });
        }
        return;
      }

      case "accepted": {
        if (current.number !== msg.number) return;
        acceptances.add(from);
        if (acceptances.size !== majority) return;
        chosen = current.value;
        publish();
        for (const client of clients) env.send(client, { type: "chosen", value: chosen });
        clients = [];
        return;
      }

      // Acceptor ------------------------------------------------------------------------------

      case "prepare": {
        if (msg.number <= promised) return;
        promised = msg.number;
        const reply: Message = { type: "promise", number: msg.number, accepted };
        // A promise has to outlive a restart, so it goes to the disk before anyone relies on it.
        await save();
        return env.send(from, reply);
      }

      case "accept":
        if (msg.proposal.number < promised) return; // promised not to
        promised = msg.proposal.number;
        accepted = msg.proposal;
        await save();
        return env.send(from, { type: "accepted", number: msg.proposal.number });
    }
  });
}

/** Skips a line that was cut short by a crash. */
function lastState(journal: string): { used: number; promised: number; accepted: Proposal | null } {
  for (const line of journal.split("\n").reverse()) {
    if (line.endsWith("}")) {
      try {
        return JSON.parse(line);
      } catch {}
    }
  }
  return { used: 0, promised: 0, accepted: null };
}
