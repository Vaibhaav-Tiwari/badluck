import type { Env } from "badluck";
import type { Labelled, Message, State } from "./scenario.ts";

/** Keeps one copy of the value, and performs reads and writes for clients. */
export function processor(env: Env<Message, State>) {
  let mine: Labelled = { label: 0, value: null };
  let lastLabel = 0; // used by the writer only
  let lastRound = 0;
  const rounds = new Map<number, (reply: Message) => void>();
  const majority = Math.floor(env.nodes.length / 2) + 1;
  env.observe(mine);

  /** Sends a message to all processors and waits for the answers of a majority. */
  function communicate(ask: (round: number) => Message): Promise<Message[]> {
    lastRound += 1;
    const round = lastRound;
    for (const node of env.nodes) env.send(node, ask(round));
    return new Promise((resolve) => {
      const replies: Message[] = [];
      rounds.set(round, (reply) => {
        replies.push(reply);
        if (replies.length === majority) resolve(replies);
      });
    });
  }

  async function write(value: string) {
    lastLabel += 1;
    const latest = { label: lastLabel, value };
    await communicate((round) => ({ type: "store", round, latest }));
  }

  async function read() {
    // Any two majorities share a processor, so this sees every write that has finished. It may
    // also see one that is still under way and has reached only some processors.
    const replies = await communicate((round) => ({ type: "query", round }));
    let latest = mine;
    for (const reply of replies) {
      if (reply.type === "latest" && reply.latest.label > latest.label) latest = reply.latest;
    }
    // Make sure that every later read sees it too.
    await communicate((round) => ({ type: "store", round, latest }));
    return latest.value;
  }

  env.onMessage(async (from, msg) => {
    switch (msg.type) {
      case "write":
        await write(msg.value);
        return env.send(from, { type: "written" });
      case "read":
        return env.send(from, { type: "value", value: await read() });
      case "store":
        if (msg.latest.label > mine.label) mine = msg.latest;
        env.observe(mine);
        return env.send(from, { type: "stored", round: msg.round });
      case "query":
        return env.send(from, { type: "latest", round: msg.round, latest: mine });
      case "stored":
      case "latest":
        return rounds.get(msg.round)?.(msg);
    }
  });
}
