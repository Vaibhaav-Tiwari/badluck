import type { HistoryEntry, Json } from "../src/index.ts";

/**
 * An independent, exponential definition of linearizability to compare the checker with. It
 * shares no code with it: objects are ordinary mutable data structures, and every subset of the
 * unfinished operations is tried in every order.
 */
export interface Reference {
  /** A fresh object. The function performs one operation and returns its output. */
  create(): (input: Json) => Json;
}

type Input = { type: string; key: string; value: Json; from: Json; to: Json; owner: string };

const register = (): ((input: Json) => Json) => {
  let value: Json = null;
  return (raw) => {
    const input = raw as Input;
    if (input.type === "read") return value;
    if (input.type === "write") {
      value = input.value;
      return null;
    }
    const matches = JSON.stringify(value) === JSON.stringify(input.from);
    if (matches) value = input.to;
    return matches;
  };
};

export const references: Record<string, Reference> = {
  register: { create: register },
  casRegister: { create: register },
  kv: {
    create: () => {
      const map = new Map<string, Json>();
      return (raw) => {
        const input = raw as Input;
        const now = map.get(input.key) ?? null;
        if (input.type === "get") return now;
        if (input.type === "delete") map.delete(input.key);
        if (input.type === "put") map.set(input.key, input.value);
        if (input.type === "cas") {
          if (now !== input.from) return false;
          map.set(input.key, input.to);
          return true;
        }
        return null;
      };
    },
  },
  log: {
    create: () => {
      const items: Json[] = [];
      return (raw) => {
        const input = raw as Input;
        return input.type === "append" ? items.push(input.value) - 1 : [...items];
      };
    },
  },
  mutex: {
    create: () => {
      const holders = new Set<string>();
      return (raw) => {
        const { type, owner } = raw as Input;
        if (type === "release") return holders.delete(owner);
        if (holders.size > 0) return false;
        holders.add(owner);
        return true;
      };
    },
  },
  queue: {
    create: () => {
      const items: Json[] = [];
      return (raw) => {
        const input = raw as Input;
        if (input.type === "dequeue") return items.shift() ?? null;
        items.push(input.value);
        return null;
      };
    },
  },
};

export function isLinearizable(reference: Reference, history: readonly HistoryEntry[]): boolean {
  const done = history.filter((entry) => entry.status === "ok");
  const open = history.filter((entry) => entry.status === "unknown");
  for (let mask = 0; mask < 1 << open.length; mask++) {
    const chosen = [...done, ...open.filter((_, i) => mask & (1 << i))];
    if (someOrder(chosen, [], (order) => fits(reference, order))) return true;
  }
  return false;
}

function someOrder<T>(rest: T[], order: T[], accept: (order: T[]) => boolean): boolean {
  if (rest.length === 0) return accept(order);
  return rest.some((next) =>
    someOrder(
      rest.filter((other) => other !== next),
      [...order, next],
      accept,
    ),
  );
}

/** Is this order consistent with real time, and with what a real object would have returned? */
export function fits(reference: Reference, order: readonly HistoryEntry[]): boolean {
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      const later = order[j]!;
      if (later.status === "ok" && later.end < order[i]!.start) return false;
    }
  }
  const object = reference.create();
  return order.every((entry) => {
    const output = object(entry.input);
    return entry.status === "unknown" || JSON.stringify(output) === JSON.stringify(entry.output);
  });
}

/** What was known right after the k-th response: later ones have not been seen yet. */
export function until(history: readonly HistoryEntry[], end: number): HistoryEntry[] {
  return history
    .filter((entry) => entry.start <= end)
    .map((entry) =>
      entry.status === "ok" && entry.end > end
        ? {
            op: entry.op,
            client: entry.client,
            input: entry.input,
            start: entry.start,
            status: "unknown",
            end: null,
            reason: "not finished yet",
          }
        : entry,
    );
}
