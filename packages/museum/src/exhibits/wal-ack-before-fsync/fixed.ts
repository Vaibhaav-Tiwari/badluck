import type { Env } from "badluck";
import type { Message, State } from "./scenario.ts";

/** A ledger on one machine. Every entry goes to a write-ahead log before it is acknowledged. */
export async function ledger(env: Env<Message, State>) {
  // Recovery. A record cut short by a crash has no closing bracket and is skipped.
  const log = (await env.disk.read("wal")) ?? "";
  const entries = [...log.matchAll(/\[(\w+)\]/g)].map((match) => match[1]!);
  env.observe({ entries });

  env.onMessage(async (from, msg) => {
    if (msg.type !== "add") return;
    await env.disk.append("wal", `[${msg.entry}]`);
    await env.disk.fsync("wal");
    entries.push(msg.entry);
    env.observe({ entries });
    env.send(from, { type: "added" });
  });
}
