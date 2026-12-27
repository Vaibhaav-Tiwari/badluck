import type { AnyScenario, Env, Plan, Trace, TraceEvent, TraceEventKind } from "../src/index.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests send whatever they like
export type AnyEnv = Env<any, any>;

/** A scenario with everything irrelevant to the test filled in. Messages take 5 ms, no jitter. */
export function sim(parts: Partial<AnyScenario>): AnyScenario {
  return {
    name: "test",
    nodes: {},
    client: async () => null,
    workload: () => [],
    faults: {},
    duration: 100,
    network: { base: 5, jitter: 0 },
    ...parts,
  };
}

export function plan(parts: Partial<Plan> = {}): Plan {
  return { version: 1, seed: 1, ops: [], faults: [], jitter: "calm", ...parts };
}

export function events<K extends TraceEventKind>(
  trace: Trace,
  kind: K,
): Extract<TraceEvent, { kind: K }>[] {
  return trace.events.filter((e): e is Extract<TraceEvent, { kind: K }> => e.kind === kind);
}

/** What nodes logged, as `[time, node, text]`. */
export function logs(trace: Trace): [number, string | null, string][] {
  return events(trace, "log").map((e) => [e.t, e.node, e.text]);
}
