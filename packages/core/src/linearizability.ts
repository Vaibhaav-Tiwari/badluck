import { BadluckError } from "./errors.ts";
import type { HistoryEntry, SequentialModel } from "./types.ts";

/** `unknown` means the budget ran out: not a pass. */
export type LinearizabilityResult =
  { result: "ok" } | { result: "unknown" } | { result: "violation"; message: string };

/** Called by `run` at the end when `scenario.model` is set. */
export function checkLinearizability(
  _model: SequentialModel<unknown, never, never>,
  _history: readonly HistoryEntry[],
): LinearizabilityResult {
  throw new BadluckError(
    "not-implemented",
    "scenario.model is set, but the linearizability checker is not implemented yet",
  );
}
