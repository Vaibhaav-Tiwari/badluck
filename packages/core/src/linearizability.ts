import { BadluckError } from "./errors.ts";
import { canonicalJson, freezeJson, type Json } from "./json.ts";
import type { HistoryEntry, Linearization, SequentialModel } from "./types.ts";

export interface LinearizabilityOptions {
  /**
   * Most calls of `model.step` in one search for an order, of which there is one per key.
   * Default 50,000, which takes a fraction of a second.
   */
  budget?: number;
}

export type LinearizabilityResult =
  /**
   * For each key, one order that explains its operations, with the state after each. It has all
   * finished and possibly some unfinished operations. Without `model.key` there is one, of key null.
   */
  | { result: "ok"; orders: { key: string | null; order: Order }[] }
  /** The budget ran out. Not a pass. */
  | { result: "unknown" }
  | ({ result: "violation"; message: string } & Linearization);

/**
 * Is there an order of the operations, consistent with when they started and ended, in which one
 * copy of the object would have given the same outputs? Unfinished operations may be placed
 * anywhere after their start, or nowhere.
 *
 * This is the algorithm of Wing & Gong with Lowe's memoisation: a depth-first search that never
 * visits the same set of placed operations with the same state twice.
 */
export function checkLinearizability<State, In, Out>(
  model: SequentialModel<State, In, Out>,
  history: readonly HistoryEntry[],
  options: LinearizabilityOptions = {},
): LinearizabilityResult {
  const { budget = 50_000 } = options;
  const object = new CheckedModel(model as unknown as SequentialModel<Json, Json, Json>);
  const parts = object.partition(history);

  const orders: { key: string | null; order: Order }[] = [];
  const impossible: { key: string | null; entries: readonly HistoryEntry[] }[] = [];
  let undecided = false;
  for (const [key, entries] of parts) {
    const found = findOrder(object, entries, budget);
    if (found === "none") impossible.push({ key, entries });
    else if (found === "unknown") undecided = true;
    else orders.push({ key, order: found });
  }
  if (impossible.length > 0) {
    // Tell the story of the key where things went wrong first.
    const failures = impossible.map(({ key, entries }) => diagnose(object, key, entries, budget));
    failures.sort((a, b) => a.stuck.end - b.stuck.end);
    const { key, stuck, prefix } = failures[0]!;
    const message = describe(stuck, prefix);
    return { result: "violation", key, stuck: stuck.op, prefix, message };
  }
  if (undecided) return { result: "unknown" };
  return { result: "ok", orders };
}

/** Guards against the mistakes in user-written models that would silently give wrong verdicts. */
class CheckedModel {
  readonly #model: SequentialModel<Json, Json, Json>;

  constructor(model: SequentialModel<Json, Json, Json>) {
    this.#model = model;
  }

  initial(): Json {
    return this.#guard(() => freezeJson(this.#model.initial(), "the initial state"));
  }

  /** The next state, or `undefined` if the output is impossible. */
  step(state: Json, entry: HistoryEntry): Json | undefined {
    return this.#guard(() => {
      const next = this.#model.step(
        state,
        entry.input,
        entry.status === "ok" ? { known: true, output: entry.output } : { known: false },
      );
      return next === false ? undefined : freezeJson(next.state, "the state");
    });
  }

  partition(history: readonly HistoryEntry[]): Map<string | null, HistoryEntry[]> {
    if (this.#model.key === undefined) return new Map([[null, [...history]]]);
    const parts = new Map<string | null, HistoryEntry[]>();
    for (const entry of history) {
      const key = this.#guard(() => this.#model.key!(entry.input));
      const part = parts.get(key);
      if (part === undefined) parts.set(key, [entry]);
      else part.push(entry);
    }
    return parts;
  }

  #guard<T>(call: () => T): T {
    try {
      return call();
    } catch (error) {
      if (error instanceof BadluckError) throw error;
      const hint =
        error instanceof TypeError
          ? " (states must be JSON values and must not be modified in place)"
          : "";
      throw new BadluckError("scenario-threw", `the model threw: ${error}${hint}`, {
        cause: error,
      });
    }
  }
}

type Order = Linearization["prefix"];

/** A point of the search: some operations have been placed and led to `state`. */
interface Frame {
  state: Json;
  /** Indices of operations that could be placed next. */
  candidates: number[];
  tried: number;
  /** The operation that led here; -1 for the start. */
  placed: number;
}

function findOrder(
  model: CheckedModel,
  history: readonly HistoryEntry[],
  budget: number,
): Order | "none" | "unknown" {
  const entries = [...history].sort((a, b) => a.start - b.start);
  const ends = entries.map((entry) => entry.end ?? Number.POSITIVE_INFINITY);
  let unfinished = ends.filter((end) => end !== Number.POSITIVE_INFINITY).length;

  const placed = new Uint32Array(Math.ceil(entries.length / 32));
  const isPlaced = (i: number) => (placed[i >>> 5]! & (1 << (i & 31))) !== 0;
  const flip = (i: number) => {
    placed[i >>> 5]! ^= 1 << (i & 31);
    if (ends[i] !== Number.POSITIVE_INFINITY) unfinished += isPlaced(i) ? -1 : 1;
  };
  let first = 0;

  /** Operations that started before every operation still to be placed has ended. */
  const candidates = (): number[] => {
    while (first < entries.length && isPlaced(first)) first++;
    const result: number[] = [];
    let earliestEnd = Number.POSITIVE_INFINITY;
    for (let i = first; i < entries.length && entries[i]!.start <= earliestEnd; i++) {
      if (isPlaced(i)) continue;
      result.push(i);
      earliestEnd = Math.min(earliestEnd, ends[i]!);
    }
    // Most urgent first. Unfinished ones go last, so that they are used only if needed.
    return result.sort((a, b) => (ends[a] === ends[b] ? a - b : ends[a]! - ends[b]!));
  };
  /** Everything before `first` is placed, so the words before it need not be in the key. */
  const signature = (state: string): string => {
    while (first < entries.length && isPlaced(first)) first++;
    return `${first}/${placed.subarray(first >>> 5).join()}/${state}`;
  };

  const initial = model.initial();
  const stack: Frame[] = [{ state: initial, candidates: candidates(), tried: 0, placed: -1 }];
  const visited = new Set<string>();
  let steps = 0;
  while (unfinished > 0) {
    const frame = stack.at(-1);
    if (frame === undefined) return "none";
    const next = frame.candidates[frame.tried++];
    if (next === undefined) {
      stack.pop();
      if (frame.placed !== -1) {
        flip(frame.placed);
        first = Math.min(first, frame.placed);
      }
      continue;
    }
    if (steps++ >= budget) return "unknown";
    const entry = entries[next]!;
    const state = model.step(frame.state, entry);
    if (state === undefined) continue;
    const text = canonicalJson(state);
    // An unfinished operation that changes nothing might as well never have happened.
    if (entry.status === "unknown" && text === canonicalJson(frame.state)) continue;
    flip(next);
    const key = signature(text);
    if (visited.has(key)) {
      flip(next);
      first = Math.min(first, next);
      continue;
    }
    visited.add(key);
    stack.push({ state, candidates: candidates(), tried: 0, placed: next });
  }
  return stack.slice(1).map((frame) => ({ op: entries[frame.placed]!.op, state: frame.state }));
}

type Finished = Extract<HistoryEntry, { status: "ok" }>;

/** Finds the first response that no order can explain, given that there is one. */
function diagnose(
  model: CheckedModel,
  key: string | null,
  history: readonly HistoryEntry[],
  budget: number,
): { key: string | null; stuck: Finished; prefix: Order } {
  const responses = history
    .filter((entry): entry is Finished => entry.status === "ok")
    .sort((a, b) => a.end - b.end);
  /** The history as known after the first `count` responses. */
  const after = (count: number) => {
    const known = new Set<HistoryEntry>(responses.slice(0, count));
    return history.map(
      (entry): HistoryEntry =>
        entry.status === "unknown" || known.has(entry)
          ? entry
          : { ...unfinished(entry), status: "unknown", end: null, reason: "still running" },
    );
  };
  // Once impossible, a history stays so: bisect. `good` responses can be explained, `bad` cannot.
  let good = 0;
  let bad = responses.length;
  let prefix: Order = [];
  while (bad - good > 1) {
    const middle = (good + bad) >>> 1;
    const found = findOrder(model, after(middle), budget);
    // Undecided: report the first response known to be impossible, which may not be the very first.
    if (found === "unknown") break;
    if (found === "none") bad = middle;
    else {
      good = middle;
      prefix = found;
    }
  }
  return { key, stuck: responses[bad - 1]!, prefix };
}

function unfinished({ op, client, input, start }: HistoryEntry) {
  return { op, client, input, start };
}

function describe(stuck: Finished, prefix: Order): string {
  const what =
    `no order of the operations explains why ${stuck.client}'s ${stuck.op} ` +
    `${JSON.stringify(stuck.input)} returned ${JSON.stringify(stuck.output)}`;
  if (prefix.length === 0) return what;
  const last = prefix.slice(-3).map(({ op }) => op);
  const ops = `${prefix.length > last.length ? "..., " : ""}${last.join(", ")}`;
  return `${what}; the ones before it fit as ${ops}, leaving the state ${JSON.stringify(prefix.at(-1)!.state)}`;
}
