import type { Plan, PlanEdit } from "badluck";

/** Which program to run: an exhibit as it is, or with some of its files replaced. */
export interface Target {
  exhibit: string;
  variant: "broken" | "fixed";
  /**
   * TypeScript sources by path within the museum (`exhibits/<slug>/broken.ts`). `null` runs the
   * exhibit that is built in.
   */
  sources: Record<string, string> | null;
}

export type Job =
  | { kind: "run"; target: Target; plan: Plan; maxEvents?: number }
  | { kind: "what-if"; target: Target; plan: Plan; edits: PlanEdit[] }
  | { kind: "search"; target: Target; seed: number; maxRuns: number }
  | { kind: "shrink"; target: Target; plan: Plan; maxRuns: number };

/** Sent back as JSON text. The receiver must not trust any of it. */
export type Report =
  | { type: "ready" }
  | { type: "trace"; job: number; trace: unknown }
  | { type: "searching"; job: number; runs: number; events: number; states: number; plan: unknown }
  | {
      type: "exhausted";
      job: number;
      runs: number;
      events: number;
      states: number;
    }
  | {
      type: "shrinking";
      job: number;
      phase: string;
      runs: number;
      note: string;
      oneMinimal: boolean;
      plan: unknown;
    }
  | { type: "done"; job: number }
  | { type: "failed"; job: number; code: string; message: string };
