import type { Violation } from "./types.ts";

/**
 * Where user code threw, as `file:line:column`, or `null` if the violation is no exception or it
 * cannot be told, for example because the trace comes from a file.
 */
export function thrownAt({ stack }: Pick<Violation, "stack">): string | null {
  const lines = (stack ?? "").split("\n");
  // V8 puts the message first, whose lines are not frames. Other engines have only frames.
  const frames = lines.filter((line) => /^\s*at /.test(line));
  const places = (frames.length > 0 ? frames : lines).flatMap(
    (line) => /([^\s(@]+:\d+:\d+)\)?$/.exec(line)?.[1] ?? [],
  );
  // Assertion libraries all throw from the same line.
  return places.find((place) => !/^node:|\/node_modules\//.test(place)) ?? places[0] ?? null;
}
