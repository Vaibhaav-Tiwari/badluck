import type { Plan, Trace } from "badluck";
import type { Edit } from "../model/edits.ts";
import { Engine } from "./host.ts";
import type { Target } from "./protocol.ts";

/** Runs the museum's own programs, one after the other. */
const engine = new Engine();
let queue: Promise<unknown> = Promise.resolve();

export function runMuseum(
  exhibit: string,
  variant: Target["variant"],
  plan: Plan,
  edits: Edit[] = [],
): Promise<Trace> {
  const target = { exhibit, variant, sources: null };
  const result = queue.then(() => engine.trace({ kind: "what-if", target, plan, edits }));
  queue = result.catch(() => {});
  return result;
}

const loaders = import.meta.glob<string>("../../../../packages/museum/src/**/*.ts", {
  query: "?raw",
  import: "default",
});
const ROOT = "../../../../packages/museum/src/";

/** Sources an exhibit may consist of, by path within the museum. Loaded when first needed. */
export async function museumSources(): Promise<Record<string, string>> {
  const entries = Object.entries(loaders)
    .map(([path, load]) => [path.slice(ROOT.length), load] as const)
    // The list of all exhibits is not part of any of them.
    .filter(([path]) => path !== "index.ts" && path !== "exhibit.ts");
  const texts = await Promise.all(entries.map(([, load]) => load()));
  // Some files are written by a script and say not to edit them. Here, that is the point.
  const clean = (text: string) => text.replace(/^\/\/ Generated .*\n/, "");
  return Object.fromEntries(entries.map(([path], i) => [path, clean(texts[i]!)]));
}
