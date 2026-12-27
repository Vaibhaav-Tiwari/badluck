// A "turn" is one macrotask. When a turn starts, every microtask of the previous one is done.

interface MessageChannelLike {
  port1: { onmessage: (() => void) | null };
  port2: { postMessage(data: null): void };
}

const host = globalThis as unknown as {
  setImmediate?: (fn: () => void) => unknown;
  MessageChannel?: new () => MessageChannelLike;
};

/**
 * Queues a macrotask. In Node and Bun, turns queued together run back to back, with nothing but
 * microtasks in between. Captured on load, before anybody patches the globals.
 */
export const queueTurn: (fn: () => void) => void = makeQueueTurn();

function makeQueueTurn(): (fn: () => void) => void {
  const { setImmediate, MessageChannel } = host;
  if (setImmediate !== undefined) return (fn) => void setImmediate(fn);
  if (MessageChannel === undefined) {
    return () => {
      throw new Error("badluck needs setImmediate or MessageChannel");
    };
  }
  const channel = new MessageChannel();
  const waiting: (() => void)[] = [];
  let next = 0;
  channel.port1.onmessage = () => {
    const fn = waiting[next++];
    if (next === waiting.length) {
      waiting.length = 0;
      next = 0;
    }
    fn?.();
  };
  return (fn) => {
    waiting.push(fn);
    channel.port2.postMessage(null);
  };
}
