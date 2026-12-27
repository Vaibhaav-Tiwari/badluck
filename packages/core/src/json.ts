/** Any value that survives `JSON.stringify` unchanged. */
export type Json =
  null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

const MAX_DEPTH = 500;

/**
 * Deep-copies and freezes a JSON-like value. Nothing the caller does to the original afterwards
 * can reach the copy, and nobody can modify the copy.
 *
 * Properties set to `undefined` are dropped, as `JSON.stringify` does. Anything else JSON cannot
 * represent (class instances, functions, `Map`, `NaN`...) throws a `TypeError` naming the path.
 */
export function freezeJson(value: unknown, what: string): Json {
  return checked(value, what, true);
}

/** Deep-copies a JSON-like value into plain objects and arrays the receiver may modify. */
export function copyJson(value: unknown, what: string): Json {
  return checked(value, what, false);
}

function checked(value: unknown, what: string, freeze: boolean): Json {
  try {
    return copy(value, 0, freeze);
  } catch (error) {
    if (error instanceof NotJson) {
      throw new TypeError(
        `${what}${error.path} ${error.message}; only plain JSON values work here`,
      );
    }
    throw error;
  }
}

/** Collects the path to the offending value while unwinding, so that success costs nothing. */
class NotJson extends Error {
  path = "";
}

function within(error: unknown, step: string): unknown {
  if (error instanceof NotJson && error.path.length < 200) error.path = step + error.path;
  return error;
}

function copy(value: unknown, depth: number, freeze: boolean): Json {
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      if (!Number.isFinite(value)) throw new NotJson(`is ${value}`);
      return value === 0 ? 0 : value; // -0 becomes 0, as it would through JSON
    case "object":
      break;
    default:
      throw new NotJson(`is a ${typeof value}`);
  }
  if (value === null) return null;
  if (depth > MAX_DEPTH) throw new NotJson("is nested too deeply or refers to itself");

  if (Array.isArray(value)) {
    const out: Json[] = [];
    for (let i = 0; i < value.length; i++) {
      try {
        out.push(copy(value[i], depth + 1, freeze));
      } catch (error) {
        throw within(error, `[${i}]`);
      }
    }
    return freeze ? Object.freeze(out) : out;
  }

  // Checking for "a prototype without a prototype" also accepts plain objects of other realms.
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
    throw new NotJson(`is a ${prototype.constructor?.name ?? "class instance"}`);
  }
  const out: Record<string, Json> = {};
  for (const key of Object.keys(value)) {
    const item = (value as Record<string, unknown>)[key];
    if (item === undefined) continue;
    let copied: Json;
    try {
      copied = copy(item, depth + 1, freeze);
    } catch (error) {
      throw within(error, `.${key}`);
    }
    if (key === "__proto__") {
      Object.defineProperty(out, key, {
        value: copied,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      out[key] = copied;
    }
  }
  return freeze ? Object.freeze(out) : out;
}

/** The same text for equal values, whatever order their properties were added in. */
export function canonicalJson(value: Json): string {
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join()}]`;
  const object = value as { readonly [key: string]: Json };
  const items = Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key]!)}`);
  return `{${items.join()}}`;
}
