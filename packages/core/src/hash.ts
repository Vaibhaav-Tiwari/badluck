import type { HistoryEntry, TraceEvent, Violation } from "./types.ts";

/** Two independent 32-bit FNV-style lanes over UTF-16 code units. Not cryptographic. */
class Hasher {
  #a = 0x811c9dc5;
  #b = 0x9747b28c;

  update(text: string): void {
    let a = this.#a;
    let b = this.#b;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      a = Math.imul(a ^ code, 0x01000193);
      b = Math.imul(b ^ code, 0x5bd1e995);
      b ^= b >>> 15;
    }
    // Mark the end, so that moving text from one update to the next changes the result.
    this.#a = Math.imul(a ^ 0x1f, 0x01000193);
    this.#b = Math.imul(b ^ 0x1f, 0x5bd1e995);
  }

  digest(): string {
    const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
    return hex(this.#a ^ (this.#b >>> 13)) + hex(this.#b ^ (this.#a >>> 16));
  }
}

/** The part of an event that every JavaScript engine agrees on. */
export function canonicalEvent(event: TraceEvent): string {
  return JSON.stringify(event.kind === "exception" ? { ...event, message: "" } : event);
}

function canonicalViolation(violation: Violation | null): string {
  if (violation === null) return "null";
  const { kind, name, message, event } = violation;
  return JSON.stringify([kind, name, kind === "exception" ? "" : message, event]);
}

export function hashTrace(
  events: readonly TraceEvent[],
  history: readonly HistoryEntry[],
  violation: Violation | null,
): string {
  const hasher = new Hasher();
  for (const event of events) hasher.update(canonicalEvent(event));
  for (const entry of history) hasher.update(JSON.stringify(entry));
  hasher.update(canonicalViolation(violation));
  return hasher.digest();
}
