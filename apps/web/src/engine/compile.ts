import { transform } from "sucrase";

/** The code could not be understood. */
export class CodeError extends Error {
  override name = "CodeError";
}

type Exports = Record<string, unknown>;
type Factory = (exports: Exports, require: (from: string) => unknown) => void;

/**
 * Prepares a program made of TypeScript files that import each other and `badluck`. The result
 * evaluates a file, and what it imports, when first asked for it.
 *
 * `evaluate` turns one module's JavaScript into a function. How to do that depends on where this
 * runs: the sandbox forbids `eval`.
 */
export function loadModules(
  sources: Record<string, string>,
  builtins: Record<string, unknown>,
  evaluate: (code: string, path: string) => Factory,
): (path: string) => Exports {
  const loaded = new Map<string, Exports>();

  const load = (path: string): Exports => {
    const existing = loaded.get(path);
    if (existing !== undefined) return existing;
    if (!Object.hasOwn(sources, path)) throw new CodeError(`there is no file ${path}`);
    const exports: Exports = {};
    loaded.set(path, exports);
    const factory = evaluate(transpile(sources[path]!, path), path);
    factory(exports, (from) => {
      if (Object.hasOwn(builtins, from)) return builtins[from];
      if (!from.startsWith("./") && !from.startsWith("../")) {
        throw new CodeError(
          `${path} imports "${from}". Only "badluck" and nearby files exist here.`,
        );
      }
      return load(resolve(path, from));
    });
    return exports;
  };
  return load;
}

/** Strips types and turns imports into `require`. Line numbers stay as they were. */
export function transpile(source: string, path: string): string {
  try {
    return transform(source, {
      transforms: ["typescript", "imports"],
      disableESTransforms: true,
      filePath: path,
    }).code;
  } catch (error) {
    const message = (error as Error).message.replace(/^Error transforming [^:]*: /, "");
    throw new CodeError(`${path}: ${message}`);
  }
}

function resolve(from: string, to: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const part of to.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}
