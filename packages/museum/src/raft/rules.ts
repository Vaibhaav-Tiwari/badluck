import type { Check, TraceEvent } from "badluck";
import type { Entry, State } from "./scenario.ts";

/** What has been seen in one run. Some rules are about the past, for example of a crashed node. */
interface Memory {
  scanned: number;
  latest: Map<string, State>;
  leaders: Map<number, string>;
  committed: { entry: Entry; by: string }[];
  broken: Partial<Record<Rule, string>>;
}

type Rule = "at most one leader per term" | "logs match" | "committed entries never change";

/** The list of events is the same object throughout a run, and only grows. */
const memories = new WeakMap<readonly TraceEvent[], Memory>();

function look(events: readonly TraceEvent[]): Memory["broken"] {
  let memory = memories.get(events);
  if (memory === undefined) {
    memory = { scanned: 0, latest: new Map(), leaders: new Map(), committed: [], broken: {} };
    memories.set(events, memory);
  }
  for (; memory.scanned < events.length; memory.scanned++) {
    const event = events[memory.scanned]!;
    if (event.kind === "observe") take(memory, event.node!, event.state as unknown as State);
  }
  return memory.broken;
}

function take(memory: Memory, node: string, state: State) {
  const { latest, leaders, committed, broken } = memory;
  const { term, log } = state;

  if (state.role === "leader") {
    const other = leaders.get(term) ?? node;
    leaders.set(term, other);
    if (other !== node) {
      broken["at most one leader per term"] ??= `${other} and ${node} both lead in term ${term}`;
    }
  }

  for (const [other, { log: theirs }] of latest) {
    if (other === node) continue;
    let index = Math.min(log.length, theirs.length);
    while (index > 0 && log[index - 1]!.term !== theirs[index - 1]!.term) index--;
    for (; index > 0; index--) {
      if (same(log[index - 1]!, theirs[index - 1]!)) continue;
      broken["logs match"] ??=
        `${node} and ${other} agree on the term of a later entry, but not on entry ${index}`;
    }
  }
  latest.set(node, state);

  for (let index = 1; index <= state.commitIndex; index++) {
    const entry = log[index - 1];
    const before = committed[index - 1];
    if (before === undefined && entry !== undefined) committed.push({ entry, by: node });
    if (before === undefined || (entry !== undefined && same(before.entry, entry))) continue;
    broken["committed entries never change"] ??=
      `${before.by} committed ${describe(before.entry)} as entry ${index}, but ${node} ` +
      (entry === undefined ? "has dropped it again" : `has ${describe(entry)} there`);
  }
}

function same(a: Entry, b: Entry): boolean {
  return a === b || (a.term === b.term && describe(a) === describe(b));
}

function describe({ term, command }: Entry): string {
  const content =
    command.type === "write"
      ? `"${command.value}"`
      : command.type === "members"
        ? `the members ${command.members.join(", ")}`
        : "nothing";
  return `${content} of term ${term}`;
}

function rule(name: Rule): Check<State> {
  return ({ events }) => look(events)[name] ?? true;
}

/** Three of the properties in figure 3 of the Raft paper, in its words: */
export const rules = {
  /** Election Safety: at most one leader can be elected in a given term. */
  "at most one leader per term": rule("at most one leader per term"),
  /** Log Matching: same index and term, then the logs are identical up to there. */
  "logs match": rule("logs match"),
  /** State Machine Safety: no two servers ever apply different entries for the same index. */
  "committed entries never change": rule("committed entries never change"),
};
