import type { Env } from "badluck";
import type { Message, Stamped, State } from "./scenario.ts";

/** Keeps one copy of the value, and performs reads and writes for clients. */
export function replica(env: Env<Message, State>) {
  let mine: Stamped = { stamp: { time: 0, node: "" }, value: null };
  let clock = 0; // the last time this replica put on a write
  let lastRound = 0;
  const rounds = new Map<number, (reply: Message) => void>();
  const majority = Math.floor(env.nodes.length / 2) + 1;
  env.observe(mine);

  /** Sends a message to all replicas and waits for the answers of a majority. */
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

  function isNewer(a: Stamped, b: Stamped): boolean {
    if (a.stamp.time !== b.stamp.time) return a.stamp.time > b.stamp.time;
    return a.stamp.node > b.stamp.node;
  }

  /** The newest copy in a majority. It is at least as new as every write that has finished. */
  async function newest(): Promise<Stamped> {
    const replies = await communicate((round) => ({ type: "query", round }));
    let copy = mine;
    for (const reply of replies) {
      if (reply.type === "copy" && isNewer(reply.copy, copy)) copy = reply.copy;
    }
    return copy;
  }

  async function write(value: string) {
    // Count instead of measuring time: one more than anything written before.
    const before = await newest();
    clock = Math.max(clock, before.stamp.time) + 1;
    const copy = { stamp: { time: clock, node: env.id }, value };
    await communicate((round) => ({ type: "store", round, copy }));
  }

  async function read() {
    const copy = await newest();
    // Make sure that every later read sees it too.
    await communicate((round) => ({ type: "store", round, copy }));
    return copy.value;
  }

  env.onMessage(async (from, msg) => {
    switch (msg.type) {
      case "write":
        await write(msg.value);
        return env.send(from, { type: "written" });
      case "read":
        return env.send(from, { type: "value", value: await read() });
      case "store":
        // The last write wins. The others are dropped, but still confirmed.
        if (isNewer(msg.copy, mine)) mine = msg.copy;
        env.observe(mine);
        return env.send(from, { type: "stored", round: msg.round });
      case "query":
        return env.send(from, { type: "copy", round: msg.round, copy: mine });
      case "stored":
      case "copy":
        return rounds.get(msg.round)?.(msg);
    }
  });
}
