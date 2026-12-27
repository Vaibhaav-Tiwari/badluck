import type { Exhibit } from "@badluck/museum";

/** What an exhibit may tell beyond what every one does. Shown when it is there. */
export type Told = Exhibit & {
  year?: number;
  difficulty?: string;
  /** What to watch for in the pinned run, in the order it happens. */
  lookAt?: readonly string[];
  simplifications?: readonly string[];
  odds?: { failures: number; runs: number };
};

/** The files behind an exhibit that are worth reading, by path within the museum. */
export interface Program {
  broken: string;
  fixed: string;
  /** Both of the above, then everything they are built from. */
  files: string[];
}

/**
 * Finds the programs of an exhibit. Usually they are `broken.ts` and `fixed.ts`, but several
 * exhibits may share one correct program, and then only the imports of `index.ts` tell.
 */
export function programOf(sources: Record<string, string>, slug: string): Program {
  const directory = `exhibits/${slug}/`;
  const index = sources[`${directory}index.ts`] ?? "";
  const find = (variant: string) => {
    const [, from] =
      new RegExp(`\\bas ${variant}\\s*,?\\s*\\}\\s*from\\s*"([^"]+)"`).exec(index) ?? [];
    return from === undefined
      ? `${directory}${variant}.ts`
      : resolvePath(`${directory}index.ts`, from);
  };
  const broken = find("broken");
  const fixed = find("fixed");
  const files = [broken, fixed, `${directory}scenario.ts`].filter((p) => Object.hasOwn(sources, p));
  for (const path of files) {
    for (const [, from] of sources[path]!.matchAll(/\bfrom\s*"(\.[^"]+)"/g)) {
      const found = resolvePath(path, from!);
      if (Object.hasOwn(sources, found) && !files.includes(found)) files.push(found);
    }
  }
  return { broken, fixed, files };
}

/** Files of the exhibit itself go by their name, shared ones by their path. */
export const nameOf = (slug: string, path: string) =>
  path.startsWith(`exhibits/${slug}/`) ? path.slice(`exhibits/${slug}/`.length) : path;
export const pathOf = (slug: string, name: string) =>
  name.includes("/") ? name : `exhibits/${slug}/${name}`;

export function resolvePath(from: string, to: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const part of to.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}
