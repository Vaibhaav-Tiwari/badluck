// The rules must notice mistakes other than the four on display, or "the fixed version survives"
// would mean little.
import { makePlan, run } from "badluck";
import { expect, test } from "vitest";
import { exhibit, variant } from "./variant.ts";

const saveThenAnswer = `        await save();
        return env.send(from, reply);
      }

      case "appended"`;
const answerThenSave = `        env.send(from, reply);
        return save();
      }

      case "appended"`;

const mistakes: [mistake: string, find: string, replace: string, rule: string][] = [
  [
    "votes for incomplete logs",
    "isFree && isComplete;",
    "isFree;",
    "committed entries never change",
  ],
  [
    "does not compare the entry before",
    "previousIndex <= log.length && termAt(previousIndex) === previousTerm",
    "previousIndex <= log.length",
    "logs match",
  ],
  [
    "loses the log in a restart",
    "JSON.stringify({ term, votedFor, log })",
    "JSON.stringify({ term, votedFor, log: [] })",
    "committed entries never change",
  ],
  [
    "answers before the entry is on the disk",
    saveThenAnswer,
    answerThenSave,
    "committed entries never change",
  ],
];

/** Power failures, and a disk so slow that they often hit data on its way. */
const harsh = {
  disk: { op: 0.1, sync: 30 },
  faults: {
    partition: { max: 3, duration: [200, 500] },
    crash: { max: 5, restartAfter: [20, 200], disk: ["lose-unsynced"] },
  },
} as const;

test.each(mistakes)(
  "a server that %s is caught",
  async (_, find, replace, rule) => {
    const scenario = { ...(await variant("raft-stale-read", "fixed", [find, replace])), ...harsh };
    const found = new Set<string>();
    for (let seed = 0; seed < 300 && !found.has(rule); seed++) {
      const { violation } = await run(scenario, makePlan(scenario, seed));
      if (violation !== null) found.add(violation.name);
    }
    expect([...found]).toContain(rule);
  },
  60_000,
);

test("the correct version survives the same treatment", async () => {
  const scenario = { ...exhibit("raft-stale-read").fixed, ...harsh };
  for (let seed = 0; seed < 300; seed++) {
    const { violation } = await run(scenario, makePlan(scenario, seed));
    expect(violation, `seed ${seed}`).toBe(null);
  }
}, 60_000);

test("servers can be removed and added again, and clients are served all the while", async () => {
  const { fixed } = exhibit("raft-membership-change");
  const inputs = [
    { type: "write", value: "v1", at: "s1" },
    { type: "remove", server: "s4", at: "s1" },
    { type: "remove", server: "s3", at: "s1" },
    { type: "write", value: "v2", at: "s2" },
    { type: "add", server: "s4", at: "s1" },
    { type: "read", at: "s2" },
  ];
  const ops = inputs.map((input, i) => ({
    id: `op${i + 1}`,
    client: "alice",
    at: 300 + 300 * i,
    input,
  }));
  const plan = { version: 1, seed: 1, jitter: "calm", ops, faults: [] } as const;
  const trace = await run({ ...fixed, duration: 3000 }, { ...plan, faults: [] });
  expect(trace.violation).toBe(null);
  expect(trace.history.map((h) => (h.status === "ok" ? h.output : h.reason))).toEqual([
    "done",
    "done",
    "done",
    "done",
    "done",
    "v2",
  ]);
});
