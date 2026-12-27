/** Something that will happen at simulated time `t` (µs). */
export interface Entry {
  readonly t: number;
  /** Order among entries with equal `t`. */
  readonly seq: number;
  readonly act: () => Outcome;
  cancelled: boolean;
}

/** What processing an entry amounted to. */
export type Outcome =
  /** Nothing happened, for example because its node is gone. */
  | "nothing"
  /** The world changed, but no user code ran. */
  | "changed"
  /** User code ran, so its microtasks must finish before anything else happens. */
  | "ran";

/** Binary heap ordered by `(t, seq)`. */
export class EventQueue {
  readonly #heap: Entry[] = [];

  push(entry: Entry): void {
    const heap = this.#heap;
    let i = heap.length;
    heap.push(entry);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const other = heap[parent]!;
      if (!before(entry, other)) break;
      heap[i] = other;
      i = parent;
    }
    heap[i] = entry;
  }

  pop(): Entry | undefined {
    const heap = this.#heap;
    const top = heap[0];
    const last = heap.pop();
    if (top === undefined || last === undefined || heap.length === 0) return top;
    const size = heap.length;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= size) break;
      if (child + 1 < size && before(heap[child + 1]!, heap[child]!)) child++;
      const other = heap[child]!;
      if (!before(other, last)) break;
      heap[i] = other;
      i = child;
    }
    heap[i] = last;
    return top;
  }
}

function before(a: Entry, b: Entry): boolean {
  return a.t < b.t || (a.t === b.t && a.seq < b.seq);
}
