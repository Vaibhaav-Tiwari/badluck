import { stripTypeScriptTypes } from "node:module";
import type { AnyScenario } from "badluck";
import { exhibits } from "../src/index.ts";

export function exhibit(slug: string) {
  return exhibits.find((exhibit) => exhibit.slug === slug)!;
}

/**
 * Builds a scenario from an exhibit's source text after some edits, the way a visitor of the
 * playground would. Used to show that a half of a fix is not enough.
 */
export async function variant(
  slug: string,
  version: "broken" | "fixed",
  ...edits: [find: string, replace: string][]
): Promise<AnyScenario> {
  const { code, program, scenario } = exhibit(slug);
  let source = code[version];
  for (const [find, replace] of edits) {
    if (source.split(find).length !== 2) throw new Error(`not found exactly once: ${find}`);
    source = source.replace(find, () => replace);
  }
  const url = `data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`;
  const module = await import(/* @vite-ignore */ url);
  return scenario(module[program] as never);
}
