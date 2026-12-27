import type { Env } from "badluck";
import type { Message, State } from "./scenario.ts";

const LEASE = 100; // ms until the lock service takes the lock back
const WORK = 10; // ms a worker needs to prepare the new contents

/** Hands out the lock to one worker at a time, each time under a higher lease number. */
function lock(env: Env<Message, State>) {
  let lease = 0;
  let holder: { worker: string; job: number } | null = null;
  const queue: { worker: string; job: number }[] = [];
  let expiry = env.setTimer(0, () => {});

  function grantNext() {
    expiry.cancel();
    holder = queue.shift() ?? null;
    if (holder !== null) {
      lease += 1;
      env.send(holder.worker, { type: "granted", job: holder.job, lease });
      // The holder may have crashed. Without a time limit nobody would ever get the lock again.
      expiry = env.setTimer(LEASE, grantNext);
    }
    publish();
  }

  function publish() {
    env.observe({
      role: "lock",
      lease,
      holder: holder?.worker ?? null,
      queue: queue.map((waiting) => waiting.worker),
    });
  }

  env.onMessage((from, msg) => {
    if (msg.type === "acquire") {
      queue.push({ worker: from, job: msg.job });
      if (holder === null) grantNext();
      else publish();
    }
    // A release that comes too late must not take the lock away from the next holder.
    if (msg.type === "release" && msg.lease === lease && holder !== null) grantNext();
  });
  publish();
}

/** Shared storage with a single file, a list of items. */
function storage(env: Env<Message, State>) {
  let items: string[] = [];
  let newest = 0;
  env.observe({ role: "storage", items, newest });

  env.onMessage((from, msg) => {
    if (msg.type !== "read" && msg.type !== "write") return;
    // Whoever holds a lower token has lost the lock, even if it does not know yet.
    if (msg.token! < newest) return env.send(from, { type: "refused", job: msg.job });
    newest = msg.token!;

    if (msg.type === "read") {
      env.send(from, { type: "contents", job: msg.job, items });
    } else {
      items = msg.items;
      env.send(from, { type: "saved", job: msg.job });
    }
    env.observe({ role: "storage", items, newest });
  });
}

/** Adds an item to the file: lock, read, change, write back, unlock. */
function worker(env: Env<Message, State>) {
  let lastJob = 0;
  const jobs: Record<string, string> = {};
  const answers = new Map<number, (reply: Message) => void>();

  function ask(to: string, msg: Message & { job: number }): Promise<Message> {
    env.send(to, msg);
    return new Promise((resolve) => answers.set(msg.job, resolve));
  }

  function progress(job: number, text: string) {
    jobs[job] = text;
    env.observe({ role: "worker", jobs });
  }

  async function add(job: number, item: string): Promise<boolean> {
    progress(job, "waiting for the lock");
    const grant = await ask("lock", { type: "acquire", job });
    if (grant.type !== "granted") return false;
    const token = grant.lease;

    progress(job, `holds lease ${grant.lease}`);
    const file = await ask("storage", { type: "read", job, token });
    if (file.type !== "contents") return false;
    await env.sleep(WORK);
    const items = [...file.items, item];
    // The lease may be over by now. This worker cannot tell: it may have been frozen until just
    // now, or be frozen right after looking at its clock.
    const result = await ask("storage", { type: "write", job, items, token });

    env.send("lock", { type: "release", lease: grant.lease });
    return result.type === "saved";
  }

  env.onMessage(async (from, msg) => {
    if (msg.type === "add") {
      lastJob += 1;
      const job = lastJob;
      const added = await add(job, msg.item);
      progress(job, added ? "done" : "refused");
      env.send(from, { type: "result", added });
    } else if ("job" in msg) {
      answers.get(msg.job)?.(msg);
    }
  });
  env.observe({ role: "worker", jobs });
}

export const system = { lock, storage, worker };
