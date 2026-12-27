// Ready-made sequential models. Inputs are objects with a `type`; extra properties are ignored, so
// an operation can also carry, say, the node to ask.
import { canonicalJson, type Json } from "./json.ts";
import type { SequentialModel } from "./types.ts";

type Outcome<Out> = { known: true; output: Out } | { known: false };

/** The operation left `state`, provided that `expected` is what it returned, if known. */
function returns<State>(outcome: Outcome<Json>, expected: Json, state: State) {
  return !outcome.known || same(outcome.output, expected) ? { state } : false;
}

function same(a: Json, b: Json): boolean {
  return a === b || canonicalJson(a) === canonicalJson(b);
}

function unknownInput(model: string, input: unknown): never {
  throw new Error(`the ${model} model does not know the operation ${JSON.stringify(input)}`);
}

export type RegisterInput = { type: "read" } | { type: "write"; value: Json };

/** One value. `read` returns it. What `write` returns is ignored. */
export function register(initial: Json = null): SequentialModel<Json, RegisterInput, Json> {
  return {
    initial: () => initial,
    step(value, input, outcome) {
      if (input.type === "read") return returns(outcome, value, value);
      if (input.type === "write") return { state: input.value };
      return unknownInput("register", input);
    },
  };
}

export type CasRegisterInput = RegisterInput | { type: "cas"; from: Json; to: Json };

/** A register whose `cas` writes `to` if the value is `from`, and returns whether it did. */
export function casRegister(initial: Json = null): SequentialModel<Json, CasRegisterInput, Json> {
  const plain = register(initial);
  return {
    initial: plain.initial,
    step(value, input, outcome) {
      if (input.type !== "cas") return plain.step(value, input, outcome);
      const matches = same(value, input.from);
      return returns(outcome, matches, matches ? input.to : value);
    },
  };
}

export type KvInput = { key: string } & (
  | { type: "get" }
  | { type: "put"; value: Json }
  | { type: "delete" }
  | { type: "cas"; from: Json; to: Json }
);

/**
 * Independent registers by name, `null` when missing. `get` returns the value and `cas` whether it
 * wrote; what `put` and `delete` return is ignored. Keys are checked separately.
 */
export function kv(): SequentialModel<Json, KvInput, Json> {
  const cell = casRegister();
  return {
    initial: () => null,
    key: (input) => input.key,
    step(value, input, outcome) {
      switch (input.type) {
        case "get":
          return cell.step(value, { type: "read" }, outcome);
        case "put":
          return { state: input.value };
        case "delete":
          return { state: null };
        case "cas":
          return cell.step(value, input, outcome);
        default:
          return unknownInput("kv", input);
      }
    },
  };
}

export type LogInput = { type: "append"; value: Json } | { type: "read" };

/**
 * An append-only log. `read` returns all entries. `append` returns the position of the new entry,
 * counting from 0, or `null` if the system does not tell.
 */
export function log(): SequentialModel<readonly Json[], LogInput, Json> {
  return {
    initial: () => [],
    step(entries, input, outcome) {
      if (input.type === "read") return returns(outcome, entries, entries);
      if (input.type === "append") {
        const state = [...entries, input.value];
        const untold = outcome.known && outcome.output === null;
        return untold ? { state } : returns(outcome, entries.length, state);
      }
      return unknownInput("log", input);
    },
  };
}

export type MutexInput = { type: "acquire" | "release"; owner: string };

/**
 * A lock. `acquire` returns whether `owner` got it, which it does exactly if nobody holds it, not
 * even `owner`. `release` returns whether `owner` held it. There is no expiry: with leases, a
 * second holder is a violation, which is the point of using this model.
 */
export function mutex(): SequentialModel<string | null, MutexInput, boolean> {
  return {
    initial: () => null,
    step(holder, input, outcome) {
      if (input.type === "acquire") {
        return returns(outcome, holder === null, holder ?? input.owner);
      }
      if (input.type === "release") {
        const held = holder === input.owner;
        return returns(outcome, held, held ? null : holder);
      }
      return unknownInput("mutex", input);
    },
  };
}

export type QueueInput = { type: "enqueue"; value: Json } | { type: "dequeue" };

/** First in, first out. `dequeue` returns `null` when empty. What `enqueue` returns is ignored. */
export function queue(): SequentialModel<readonly Json[], QueueInput, Json> {
  return {
    initial: () => [],
    step(items, input, outcome) {
      if (input.type === "enqueue") return { state: [...items, input.value] };
      if (input.type === "dequeue") return returns(outcome, items[0] ?? null, items.slice(1));
      return unknownInput("queue", input);
    },
  };
}
