import type { AnyScenario, Plan, Violation } from "badluck";

/** One documented bug: a broken program, its fix, and the smallest way to tell them apart. */
export interface Exhibit {
  /** Same as the directory name. */
  slug: string;
  title: string;
  /** Exhibits with the same room are shown together. */
  room: string;
  /** One sentence. */
  summary: string;
  /** What happens and why, in plain words. Paragraphs. */
  story: string[];
  /** Primary sources that were read while writing the exhibit. */
  sources: { title: string; url: string; note: string }[];
  /** Same scenario, except for the program its nodes run. */
  broken: AnyScenario;
  fixed: AnyScenario;
  /** A plan under which `broken` fails and `fixed` does not. Every part of it is needed. */
  plan: Plan;
  /** The violation this exhibit is about. */
  violation: Pick<Violation, "kind" | "name">;
  /** Random plans, seeds counting from 0: `broken` fails within, `fixed` survives all. */
  budget: { broken: number; fixed: number };
}
