import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AnyScenario, Removal, Trace } from "badluck";
import { UsageError } from "./usage-error.ts";

type Engine = typeof import("badluck");

/** Where a scenario comes from: a module of the user, or the museum. */
export type Source =
  { file: string; scenario: string | null } | { museum: string; version: "broken" | "fixed" };

/** A saved failure. Has everything to look at it; running it again needs the code as well. */
export interface CaseFile {
  format: "badluck-case";
  version: 1;
  /** `file` is relative to the case file. */
  source: Source;
  trace: Trace;
  shrunk: { oneMinimal: boolean; removals: Removal[] } | null;
}

/** `museum:slug`, `museum:slug:fixed`, or a path. */
export function parseSource(spec: string, scenario: string | null): Source {
  const [prefix, slug, version = "broken"] = spec.split(":");
  if (prefix !== "museum" || slug === undefined) return { file: resolve(spec), scenario };
  if (version !== "broken" && version !== "fixed") {
    throw new UsageError(`"${spec}": an exhibit is either broken or fixed`);
  }
  return { museum: slug, version };
}

/** Imports the scenario, and the engine to run it with. */
export async function load(source: Source): Promise<{ engine: Engine; scenario: AnyScenario }> {
  if ("museum" in source) {
    const exhibit = await findExhibit(source.museum);
    return { engine: await import("badluck"), scenario: exhibit[source.version] };
  }
  const { file, scenario } = source;
  if (!existsSync(file)) throw new UsageError(`there is no file ${file}`);
  recogniseModules();
  const engine = await engineOf(file);
  let module: Record<string, unknown>;
  try {
    module = await import(pathToFileURL(file).href);
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") {
      throw new UsageError(
        `${(error as Error).message}\nNode removes types but does not translate TypeScript. ` +
          "Enums, namespaces and parameter properties do not work; see erasableSyntaxOnly.",
      );
    }
    if (error instanceof SyntaxError && /does not provide an export named/.test(error.message)) {
      // Its stack begins with the file and the line.
      const where = error.stack?.split("\n    at ")[0];
      throw new UsageError(`${where}\nIf that is a type, import it with \`import type\`.`);
    }
    throw error;
  }
  return { engine, scenario: choose(file, module, scenario) };
}

let recognising = false;

/**
 * Node takes a file for CommonJS if the package.json says so, which is what `npm init` writes, and
 * warns if there is no type. A file with an `import` or `export` statement can only be a module.
 */
function recogniseModules(): void {
  if (recognising) return;
  recognising = true;
  registerHooks({
    load(url, context, next) {
      const extension = /^file:(?!.*\/node_modules\/).*\.([jt]s)(\?.*)?$/.exec(url)?.[1];
      if (extension === undefined || context.format?.startsWith("module")) {
        return next(url, context);
      }
      if (!isModule(readFileSync(new URL(url), "utf8"))) return next(url, context);
      return next(url, { ...context, format: extension === "ts" ? "module-typescript" : "module" });
    },
  });
}

/** Comments, and strings, in which anything may look like a statement. */
const NOT_CODE =
  /\/\*[\s\S]*?\*\/|\/\/.*|`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g;

function isModule(source: string): boolean {
  // `import(...)` and `import.meta` are expressions; the first is fine in CommonJS.
  const code = source.replace(NOT_CODE, (text) => (/^["'`]/.test(text) ? '""' : " "));
  return /(?:^|;)\s*(import\s*["{*]|import\s+[\w$]|export\s*[{*]|export\s+[\w$])/m.test(code);
}

export async function findExhibit(slug: string) {
  const { exhibits } = await import("@badluck/museum");
  const exhibit = exhibits.find((exhibit) => exhibit.slug === slug);
  if (exhibit !== undefined) return exhibit;
  const slugs = exhibits.map((exhibit) => `  ${exhibit.slug}`).join("\n");
  throw new UsageError(`the museum has no exhibit "${slug}". It has:\n${slugs}`);
}

/**
 * The engine must be the copy that the user's file imports, or else it would not recognise errors
 * like `Indeterminate`. If the project has none, imports of badluck get ours.
 */
async function engineOf(file: string): Promise<Engine> {
  try {
    const path = createRequire(file).resolve("badluck");
    return await import(pathToFileURL(path).href);
  } catch (error) {
    if ((error as { code?: string }).code !== "MODULE_NOT_FOUND") throw error;
  }
  const url = import.meta.resolve("badluck");
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === "badluck" ? { url, shortCircuit: true } : next(specifier, context),
  });
  return import("badluck");
}

function choose(file: string, module: Record<string, unknown>, name: string | null): AnyScenario {
  const values = Object.values(module).flatMap((value) => (Array.isArray(value) ? value : [value]));
  const scenarios = [...new Set(values)].filter(isScenario);
  if (scenarios.length === 0) {
    throw new UsageError(
      `${file} exports no scenario. Export an object with name, nodes, client, workload, faults ` +
        "and duration, for example as the default export.",
    );
  }
  const names = scenarios.map((scenario) => `  ${scenario.name}`).join("\n");
  const chosen = name === null ? scenarios : scenarios.filter((s) => s.name === name);
  if (chosen.length === 1) return chosen[0]!;
  throw new UsageError(
    chosen.length === 0
      ? `${file} has no scenario "${name}". It has:\n${names}`
      : `${file} has several scenarios. Choose one with --scenario <name>:\n${names}`,
  );
}

/** Whether this is meant to be a scenario. The engine says what is wrong with it, if anything. */
function isScenario(value: unknown): value is AnyScenario {
  if (typeof value !== "object" || value === null) return false;
  const { nodes, client } = value as Record<string, unknown>;
  return typeof nodes === "object" && nodes !== null && typeof client === "function";
}

export function readCase(path: string): CaseFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new UsageError(`cannot read ${path}`);
  }
  let content: Partial<CaseFile> | null;
  try {
    content = JSON.parse(text);
  } catch {
    throw new UsageError(`${path} is not JSON`);
  }
  if (
    content?.format !== "badluck-case" ||
    !content.trace?.plan ||
    !Array.isArray(content.trace.events) ||
    !Array.isArray(content.trace.history) ||
    typeof content.source !== "object" ||
    content.source === null
  ) {
    throw new UsageError(`${path} is not a badluck case file`);
  }
  if (content.version !== 1) {
    throw new UsageError(`${path} was written by another version of badluck (${content.version})`);
  }
  return content as CaseFile;
}
