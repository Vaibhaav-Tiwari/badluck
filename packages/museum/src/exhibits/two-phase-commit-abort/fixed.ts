import type { Env } from "badluck";
import type { Message, State, Verdict } from "./scenario.ts";

const PATIENCE = 50; // ms to wait for an answer

/** Asks all participants to vote, then decides once and for all. */
async function coordinator(env: Env<Message, State>) {
  const participants = env.nodes.filter((node) => node !== env.id);
  const orders: State = {};
  const votes = new Map<string, Set<string>>();
  const clients = new Map<string, string>();

  // Only commits are in the log. An order that is not there was not committed before the crash,
  // and will never be, so it counts as aborted.
  for (const { tx } of await readLog(env)) orders[tx] = "committed";
  env.observe(orders);

  function announce(tx: string, verdict: Verdict) {
    orders[tx] = verdict;
    env.observe(orders);
    const client = clients.get(tx);
    if (client !== undefined) env.send(client, { type: "verdict", tx, verdict });
    for (const node of participants) env.send(node, { type: "verdict", tx, verdict });
  }

  env.onMessage(async (from, msg) => {
    if (msg.type === "order") {
      const { tx } = msg;
      orders[tx] = "collecting votes";
      env.observe(orders);
      votes.set(tx, new Set());
      clients.set(tx, from);
      for (const node of participants) env.send(node, { type: "prepare", tx });
      env.setTimer(PATIENCE, () => {
        if (votes.delete(tx)) announce(tx, "aborted");
      });
    }

    if (msg.type === "vote") {
      const { tx } = msg;
      const yes = votes.get(tx);
      if (yes === undefined) return; // decided already
      if (msg.yes) yes.add(from);
      else if (votes.delete(tx)) announce(tx, "aborted");
      if (yes.size === participants.length) {
        votes.delete(tx);
        // This is the moment of the commit. Nobody may hear of it before it is on the disk.
        await writeLog(env, tx, "committed");
        announce(tx, "committed");
      }
    }

    if (msg.type === "inquire") {
      const order = orders[msg.tx] ?? "aborted";
      if (order === "committed" || order === "aborted") {
        env.send(from, { type: "verdict", tx: msg.tx, verdict: order });
      }
    }
  });
}

/** Takes part in orders. Handles one at a time, because an order in doubt keeps its locks. */
async function participant(env: Env<Message, State>) {
  const orders: State = {};
  for (const { tx, status } of await readLog(env)) orders[tx] = status;
  env.observe(orders);
  for (const tx of Object.keys(orders)) waitForVerdict(tx);

  /** Voting yes gave up the right to abort. From then on only the coordinator can decide. */
  function waitForVerdict(tx: string) {
    env.setTimer(PATIENCE, () => {
      if (orders[tx] !== "in doubt") return;
      env.send("coordinator", { type: "inquire", tx });
      waitForVerdict(tx);
    });
  }

  async function finish(tx: string, verdict: Verdict) {
    orders[tx] = verdict;
    await writeLog(env, tx, verdict);
    env.observe(orders);
  }

  env.onMessage(async (from, msg) => {
    if (msg.type === "prepare") {
      const { tx } = msg;
      if (orders[tx] !== undefined) return;
      if (Object.values(orders).includes("in doubt")) {
        // Before voting yes, a participant is free to refuse.
        orders[tx] = "aborted";
        env.observe(orders);
        return env.send(from, { type: "vote", tx, yes: false });
      }
      orders[tx] = "in doubt";
      env.observe(orders);
      await writeLog(env, tx, "in doubt");
      env.send(from, { type: "vote", tx, yes: true });
      waitForVerdict(tx);
    }
    if (msg.type === "verdict" && orders[msg.tx] === "in doubt") await finish(msg.tx, msg.verdict);
  });
}

type Status = "in doubt" | Verdict;

async function writeLog(env: Env<Message, State>, tx: string, status: Status) {
  await env.disk.append("log", `[${tx}: ${status}]`);
  await env.disk.fsync("log");
}

/** A record cut short by a crash has no closing bracket and is skipped. */
async function readLog(env: Env<Message, State>): Promise<{ tx: string; status: Status }[]> {
  const log = (await env.disk.read("log")) ?? "";
  const records = log.matchAll(/\[(\w+): (in doubt|committed|aborted)\]/g);
  return [...records].map(([, tx, status]) => ({ tx: tx!, status: status as Status }));
}

export const system = { coordinator, participant };
