import type { AnyScenario, Plan, Violation } from "badluck";

/** One documented bug: a broken program, its fix, and the smallest way to tell them apart. */
export interface Exhibit {
  /** Same as the directory name. */
  slug: string;
  title: string;
  /** Exhibits with the same room are shown together. */
  room: string;
  /** Year of the source that describes the problem. */
  year: number;
  /** How much one has to know to follow the story. */
  difficulty: "easy" | "medium" | "hard";
  /** One sentence that makes people want to know more. */
  summary: string;
  /** What happens and why, in plain words. Paragraphs. */
  story: string[];
  /** What to watch for in the trace of the pinned plan, in the order it happens. */
  lookAt: string[];
  /** Primary sources that were read while writing the exhibit. */
  sources: { title: string; url: string; note: string }[];
  /** What was left out or changed compared to the real protocol. */
  simplifications: string[];

  /** The source files, as text. */
  code: {
    broken: string;
    fixed: string;
    /** Message types, clients, faults and rules. */
    scenario: string;
    /** What `scenario.ts` imports, by path within `src`. Several exhibits use the same files. */
    shared?: Readonly<Record<string, string>>;
  };
  /** What `broken.ts` and `fixed.ts` export. To run edited code, pass this to `scenario`. */
  program: string;
  scenario: (program: never) => AnyScenario;
  /** Same scenario, except for the program its nodes run. */
  broken: AnyScenario;
  fixed: AnyScenario;

  /** A plan under which `broken` fails and `fixed` does not. Every part of it is needed. */
  plan: Plan;
  /** The violation this exhibit is about. */
  violation: Pick<Violation, "kind" | "name">;
  /** Random plans, seeds counting from 0: `broken` fails within, `fixed` survives all. */
  budget: { broken: number; fixed: number };
  /** Measured by `pnpm soak`: how many of this many random plans break `broken` as described. */
  odds: { failures: number; runs: number };
}
