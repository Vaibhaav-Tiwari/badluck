import type { Env } from "badluck";
import type { Entry, Message, State } from "./scenario.ts";

const FETCH = 15; // ms between two fetches of a follower
const ALIVE = 10; // ms between two signs of life to the controller
const SILENCE = 40; // ms without a sign of life until the controller replaces a leader

/** Keeps a copy of the log. The leader takes messages from clients, the follower copies them. */
async function broker(env: Env<Message, State>) {
  const other = env.nodes.find((node) => node.startsWith("broker") && node !== env.id)!;
  let role: "leader" | "follower" | "starting" = "starting";
  let epoch = 0;
  let log: Entry[] = JSON.parse((await env.disk.read("log")) ?? "[]");
  let highWatermark = Number((await env.disk.read("high-watermark")) ?? 0);
  let clients: { offset: number; client: string }[] = []; // waiting for an acknowledgement
  publish();

  function publish() {
    env.observe({ role, epoch, log, highWatermark });
  }

  async function truncate(offset: number) {
    log = log.slice(0, offset);
    highWatermark = Math.min(highWatermark, log.length);
    await saveLog();
  }

  async function saveLog() {
    publish();
    await env.disk.write("log", JSON.stringify(log));
  }

  async function raiseHighWatermark(offset: number) {
    if (offset <= highWatermark) return;
    highWatermark = offset;
    publish();
    await env.disk.write("high-watermark", `${highWatermark}`);
  }

  /** Copies the leader's log until somebody else leads. */
  async function follow() {
    const started = epoch;
    // The end of this log may be missing on the leader, and then has to go. Only entries before
    // the high watermark are known to be on both brokers, so keep those.
    await truncate(highWatermark);
    while (role === "follower" && epoch === started) {
      env.send(other, { type: "fetch", epoch, offset: log.length });
      await env.sleep(FETCH);
    }
  }

  env.onMessage(async (from, msg) => {
    switch (msg.type) {
      case "leadership":
        if (msg.epoch < epoch || (msg.epoch === epoch && role !== "starting")) return;
        epoch = msg.epoch;
        role = msg.leader === env.id ? "leader" : "follower";
        clients = [];
        publish();
        return role === "follower" ? follow() : undefined;

      case "produce":
        if (role !== "leader") return env.send(from, { type: "not-leader" });
        log.push({ epoch, text: msg.text });
        clients.push({ offset: log.length, client: from });
        return saveLog();

      case "fetch":
        if (role !== "leader" || msg.epoch !== epoch) return;
        // Asking for what comes after this offset, the follower says that it has all before it.
        await raiseHighWatermark(msg.offset);
        for (const { offset, client } of clients) {
          if (offset <= highWatermark) env.send(client, { type: "acknowledged" });
        }
        clients = clients.filter(({ offset }) => offset > highWatermark);
        return env.send(from, {
          type: "entries",
          epoch,
          offset: msg.offset,
          entries: log.slice(msg.offset),
          highWatermark,
        });

      case "entries":
        if (role !== "follower" || msg.epoch !== epoch || msg.offset !== log.length) return;
        if (msg.entries.length > 0) {
          log.push(...msg.entries);
          await saveLog();
        }
        // The follower learns only from the next answer that these entries are on both brokers.
        return raiseHighWatermark(msg.highWatermark);
    }
  });

  for (;;) {
    env.send("controller", { type: "alive", incarnation: env.incarnation });
    await env.sleep(ALIVE);
  }
}

/** Decides who leads. Every leader gets a higher epoch than the one before. */
async function controller(env: Env<Message, State>) {
  let { epoch, leader } = JSON.parse(
    (await env.disk.read("leadership")) ?? '{ "epoch": 1, "leader": "broker1" }',
  ) as { epoch: number; leader: string };
  const lastSign = new Map<string, number>();
  const incarnations = new Map<string, number>();
  env.observe({ role: "controller", epoch, leader });

  async function elect(broker: string) {
    epoch += 1;
    leader = broker;
    lastSign.set(leader, env.monotonic());
    env.observe({ role: "controller", epoch, leader });
    await env.disk.write("leadership", JSON.stringify({ epoch, leader }));
  }

  env.onMessage(async (from, msg) => {
    if (msg.type !== "alive") return;
    // A leader that has restarted starts a new epoch.
    const known = incarnations.get(from) ?? msg.incarnation;
    if (msg.incarnation < known) return;
    incarnations.set(from, msg.incarnation);
    lastSign.set(from, env.monotonic());
    if (from === leader && msg.incarnation > known) await elect(from);
    // An acknowledged message is on both brokers, so either may take over.
    if (from !== leader && env.monotonic() - (lastSign.get(leader) ?? 0) > SILENCE) {
      await elect(from);
    }
    env.send(from, { type: "leadership", epoch, leader });
  });
}

export const system = { broker, controller };
