// Measures how fast the engine is: `pnpm bench`, or `bun packages/core/scripts/throughput.ts`.
import { type Env, makePlan, run, type Scenario } from "../src/index.ts";

type Msg = { type: "ping" | "pong"; round: number; entries: { term: number; value: string }[] };

/** Heartbeats with small payloads, timers, disk writes and an invariant: a typical protocol. */
function node(env: Env<Msg>) {
  let round = 0;
  env.onMessage(async (from, msg) => {
    if (msg.type === "ping") {
      await env.disk.append("log", `${msg.round};`);
      env.send(from, { type: "pong", round: msg.round, entries: [] });
    }
  });
  const tick = () => {
    round++;
    env.observe({ round });
    for (const peer of env.nodes) {
      if (peer !== env.id) {
        env.send(peer, { type: "ping", round, entries: [{ term: 1, value: "x" }] });
      }
    }
    env.setTimer(50, tick);
  };
  env.setTimer(50, tick);
}

const nodes = Object.fromEntries(["n1", "n2", "n3", "n4", "n5"].map((id) => [id, node]));
const scenario = (duration: number): Scenario<Msg> => ({
  name: "throughput",
  nodes,
  client: async () => null,
  workload: () => [],
  faults: { crash: { max: 2 }, partition: { max: 2 } },
  duration,
  network: { base: 5, jitter: 20, loss: 0.01 },
  invariants: { up: (world) => Object.keys(world.nodes).length === 5 || "a node vanished" },
});

async function measure(label: string, duration: number, runs: number, readHash: boolean) {
  const s = scenario(duration);
  for (let seed = 0; seed < 20; seed++) await run(s, makePlan(s, seed)); // warm up
  let events = 0;
  let steps = 0;
  const start = performance.now();
  for (let seed = 0; seed < runs; seed++) {
    const trace = await run(s, makePlan(s, seed));
    events += trace.events.length;
    steps += trace.stats.steps;
    if (readHash && trace.hash === "") throw new Error("no hash");
  }
  const seconds = (performance.now() - start) / 1000;
  const rate = (n: number) => Math.round(n / seconds).toLocaleString("en-US");
  console.log(
    `${label}: ${rate(events)} trace events/s, ${rate(steps)} steps/s, ${rate(runs)} runs/s ` +
      `(${Math.round(events / runs)} events per run, ${seconds.toFixed(2)} s)`,
  );
}

await measure("short runs         ", 500, 1000, false);
await measure("short runs, hashed ", 500, 1000, true);
await measure("long runs          ", 20_000, 20, false);
await measure("long runs, hashed  ", 20_000, 20, true);
