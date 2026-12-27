import type { Json } from "badluck";

export type Change = "same" | "added" | "removed" | "changed";

/** One line of a value written out over several lines. */
export interface DiffRow {
  depth: number;
  /** Property name or array index. */
  key: string | number | null;
  change: Change;
  /** `[`, `{`, `]` or `}` for the lines around nested values. */
  bracket: "[" | "{" | "]" | "}" | null;
  /** The value on this line, unless it is a bracket. */
  value: Json;
  /** For `changed`: what it was. */
  was: Json;
}

export const sameJson = (a: Json, b: Json) => a === b || JSON.stringify(a) === JSON.stringify(b);

type Obj = { readonly [key: string]: Json };
const isArray = (value: Json): value is readonly Json[] => Array.isArray(value);
const isObject = (value: Json): value is Obj =>
  typeof value === "object" && value !== null && !isArray(value);
const isSimple = (value: Json) =>
  typeof value !== "object" || value === null || Object.keys(value).length === 0;

/** What did not change inside fits on one line up to this many characters. */
const ONE_LINE = 56;
/** The outermost value is always written out: it is what one came to read. */
const fits = (value: Json, depth: number) =>
  isSimple(value) || (depth > 0 && JSON.stringify(value).length <= ONE_LINE);

/** Writes out `after`, marking what differs from `before`. `undefined` means there was nothing. */
export function diffJson(before: Json | undefined, after: Json): DiffRow[] {
  const rows: DiffRow[] = [];
  walk(rows, 0, null, before, after);
  return rows;
}

function walk(
  rows: DiffRow[],
  depth: number,
  key: string | number | null,
  before: Json | undefined,
  after: Json,
): void {
  const line = (change: Change, value: Json, was: Json = null) =>
    rows.push({ depth, key, change, bracket: null, value, was });

  if (before !== undefined && fits(after, depth) && sameJson(before, after)) {
    line("same", after);
  } else if (before !== undefined && isArray(before) && isArray(after)) {
    if (isSimple(before) && isSimple(after)) return void line("same", after);
    bracket(rows, depth, key, "same", "[", () => walkArray(rows, depth + 1, before, after));
  } else if (before !== undefined && isObject(before) && isObject(after)) {
    if (isSimple(before) && isSimple(after)) return void line("same", after);
    bracket(rows, depth, key, "same", "{", () => {
      for (const name of new Set([...Object.keys(after), ...Object.keys(before)])) {
        const old = Object.hasOwn(before, name) ? before[name] : undefined;
        if (Object.hasOwn(after, name)) walk(rows, depth + 1, name, old, after[name]!);
        else whole(rows, depth + 1, name, "removed", old!);
      }
    });
  } else if (before === undefined) {
    whole(rows, depth, key, "added", after);
  } else if (isSimple(before) && isSimple(after)) {
    if (sameJson(before, after)) line("same", after);
    else line("changed", after, before);
  } else {
    whole(rows, depth, key, "removed", before);
    whole(rows, depth, key, "added", after);
  }
}

/** Skips the common beginning and end, so that removing the first item does not change them all. */
function walkArray(
  rows: DiffRow[],
  depth: number,
  before: readonly Json[],
  after: readonly Json[],
) {
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && sameJson(before[head]!, after[head]!)) head++;
  let tail = 0;
  while (
    tail < shorter - head &&
    sameJson(before[before.length - 1 - tail]!, after[after.length - 1 - tail]!)
  ) {
    tail++;
  }
  const paired = Math.min(before.length, after.length) - tail;
  for (let i = 0; i < head; i++) whole(rows, depth, i, "same", after[i]!);
  for (let i = head; i < paired; i++) walk(rows, depth, i, before[i], after[i]!);
  for (let i = Math.max(head, paired); i < before.length - tail; i++) {
    whole(rows, depth, i, "removed", before[i]!);
  }
  for (let i = Math.max(head, paired); i < after.length - tail; i++) {
    whole(rows, depth, i, "added", after[i]!);
  }
  for (let i = after.length - tail; i < after.length; i++) whole(rows, depth, i, "same", after[i]!);
}

function whole(
  rows: DiffRow[],
  depth: number,
  key: string | number | null,
  change: Change,
  value: Json,
): void {
  if (fits(value, depth)) {
    rows.push({ depth, key, change, bracket: null, value, was: null });
  } else if (isArray(value)) {
    bracket(rows, depth, key, change, "[", () => {
      for (const [i, item] of value.entries()) whole(rows, depth + 1, i, change, item);
    });
  } else {
    bracket(rows, depth, key, change, "{", () => {
      for (const [name, item] of Object.entries(value as Obj)) {
        whole(rows, depth + 1, name, change, item);
      }
    });
  }
}

function bracket(
  rows: DiffRow[],
  depth: number,
  key: string | number | null,
  change: Change,
  open: "[" | "{",
  contents: () => void,
): void {
  rows.push({ depth, key, change, bracket: open, value: null, was: null });
  contents();
  const close = open === "[" ? "]" : "}";
  rows.push({ depth, key: null, change, bracket: close, value: null, was: null });
}
