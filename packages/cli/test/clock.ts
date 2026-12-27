// Preloaded into the command by tests about time: its clock only moves when the scenario calls
// `pass`, so that no verdict depends on how fast this machine is.
import { setImmediate } from "node:timers/promises";
import { BroadcastChannel, isMainThread } from "node:worker_threads";

declare global {
  /** Lets `ms` go by, in the worker and for the watchdog that looks after it. */
  var pass: (ms: number) => void;
}

const channel = new BroadcastChannel("clock");
let now = 0;

if (isMainThread) {
  const timers = new Map<number, { due: number; act: () => void }>();
  let last = 0;
  globalThis.setTimeout = ((act: () => void, ms: number) => {
    timers.set(++last, { due: now + ms, act });
    return last;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => timers.delete(id)) as typeof clearTimeout;

  channel.onmessage = async (event) => {
    const { ms, gate } = (event as { data: { ms: number; gate: Int32Array } }).data;
    // What the worker posted before this is already here, but maybe in another queue.
    await setImmediate();
    await setImmediate();
    now += ms;
    for (const [id, { due, act }] of timers) {
      if (due <= now && timers.delete(id)) act();
    }
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
  };
} else {
  performance.now = () => now;
  globalThis.pass = (ms) => {
    now += ms;
    const gate = new Int32Array(new SharedArrayBuffer(4));
    channel.postMessage({ ms, gate });
    Atomics.wait(gate, 0, 0);
  };
}
channel.unref();
