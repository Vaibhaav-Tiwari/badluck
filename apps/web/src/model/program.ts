import type { Exhibit } from "@badluck/museum";

/** One source file of an exhibit. */
export interface ProgramFile {
  /** Where other files import it from. */
  path: string;
  text: string;
}

const pathIn = (slug: string, name: string) => `exhibits/${slug}/${name}`;

/**
 * The files a visitor can read and change, by the name they are shown under. Files that several
 * exhibits share go by their path.
 */
export function filesOf({ slug, code }: Exhibit): Record<string, ProgramFile> {
  const files: Record<string, ProgramFile> = {
    "broken.ts": { path: pathIn(slug, "broken.ts"), text: code.broken },
    "fixed.ts": { path: pathIn(slug, "fixed.ts"), text: code.fixed },
    "scenario.ts": { path: pathIn(slug, "scenario.ts"), text: code.scenario },
  };
  for (const [path, text] of Object.entries(code.shared ?? {})) {
    files[path] = { path, text };
  }
  return files;
}

/** Everything needed to run an exhibit from source, by path, after changing some of its files. */
export function sourcesOf(
  exhibit: Exhibit,
  changes: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const files = filesOf(exhibit);
  const sources = Object.fromEntries(Object.values(files).map(({ path, text }) => [path, text]));
  for (const [name, text] of Object.entries(changes)) {
    // A link may bring files that the exhibit does not have. They can only be imported.
    sources[files[name]?.path ?? pathIn(exhibit.slug, name)] = text;
  }
  return sources;
}
