// "A violation occurred" is not enough: these tests check that each exhibit fails for the reason
// its story gives, and that no part of the fix can be left out.
import { type AnyScenario, diskAt, makePlan, run, type Trace, type TraceEvent } from "badluck";
import { describe, expect, test } from "vitest";
import type { State as Kafka } from "../src/exhibits/truncate-to-high-watermark/scenario.ts";
import type { State as Raft } from "../src/raft/scenario.ts";
import { exhibit, variant } from "./variant.ts";

async function pinned(slug: string) {
  const { broken, fixed, plan } = exhibit(slug);
  return { broken: await run(broken, plan), fixed: await run(fixed, plan) };
}

/** What a node observed, in order. */
function states<S>(trace: Trace, node: string): { t: number; state: S }[] {
  return trace.events.flatMap((e) =>
    e.kind === "observe" && e.node === node ? [{ t: e.t, state: e.state as S }] : [],
  );
}

function sends(trace: Trace, tag: string, from: string, to?: string) {
  return trace.events.filter(
    (e): e is TraceEvent & { kind: "send" } =>
      e.kind === "send" && e.tag === tag && e.from === from && (to === undefined || e.to === to),
  );
}

function at(trace: Trace, kind: TraceEvent["kind"], node: string | null): number {
  return trace.events.find((e) => e.kind === kind && e.node === node)!.t;
}

function answer(trace: Trace, op: string) {
  const entry = trace.history.find((h) => h.op === op)!;
  return entry.status === "ok" ? entry.output : "no answer";
}

async function firstViolation(scenario: AnyScenario, runs: number) {
  for (let seed = 0; seed < runs; seed++) {
    const { violation } = await run(scenario, makePlan(scenario, seed));
    if (violation !== null) return violation;
  }
  return null;
}

test("wal: the confirmed entry was in the buffer and not on the disk", async () => {
  const { broken } = await pinned("wal-ack-before-fsync");
  const crash = broken.events.find((e) => e.kind === "crash")!;
  const [file] = diskAt(broken, "db", crash.id - 1);
  expect(file).toEqual({ path: "wal", current: "[entry1]", durable: null });
  // If only the process dies, nothing is lost.
  const { broken: scenario, plan } = exhibit("wal-ack-before-fsync");
  const kept = plan.faults.map((fault) => ({ ...fault, disk: "keep" as const }));
  expect((await run(scenario, { ...plan, faults: kept as typeof plan.faults })).violation).toBe(
    null,
  );
});

describe("rename", () => {
  const slug = "rename-without-fsync";
  const syncFile = `    await env.disk.fsync("settings.new");\n`;
  const syncDirectory = `    await env.disk.syncDir();\n`;

  test("the name survived the power failure and the contents did not", async () => {
    const { broken } = await pinned(slug);
    expect(broken.violation!.message).toBe('the settings file is damaged: ""');
  });

  test("without the fsync of the file, a synced rename makes it worse", async () => {
    const half = await variant(slug, "fixed", [syncFile, ""]);
    expect((await firstViolation(half, 50))?.message).toMatch(/damaged/);
  });

  test("without the sync of the directory, saved settings go back to older ones", async () => {
    const half = await variant(slug, "fixed", [syncDirectory, ""]);
    const messages = new Set<string>();
    for (let seed = 0; seed < 500; seed++) {
      const message = (await run(half, makePlan(half, seed))).violation?.message;
      if (message !== undefined) messages.add(message.replace(/theme\d/g, "X"));
    }
    // The contents are always complete. It is the change of name that gets lost.
    expect([...messages].sort()).toEqual([
      "X was saved, but the file is back to X",
      "the settings file is missing",
    ]);
  });
});

describe("lock", () => {
  const slug = "lock-without-fencing";

  test("the write that does the damage comes from a worker whose lease is over", async () => {
    const { broken, fixed } = await pinned(slug);
    const second = sends(broken, "granted", "lock", "worker2")[0]!;
    const late = sends(broken, "write", "worker1")[0]!;
    expect(second.msg).toMatchObject({ lease: 2 });
    expect(late.t).toBeGreaterThan(second.t);
    expect(late.t).toBe(at(broken, "resume", "worker1"));
    expect(sends(fixed, "refused", "storage", "worker1")).toHaveLength(1);
    expect(answer(fixed, "op1")).toBe(false);
  });

  test("a token on writes alone does not protect read-change-write", async () => {
    const half = await variant(
      slug,
      "fixed",
      [`type: "read", job, token }`, `type: "read", job }`],
      ["if (msg.token! < newest)", `if (msg.type === "write" && msg.token! < newest)`],
      ["newest = msg.token!;", `if (msg.type === "write") newest = msg.token!;`],
    );
    expect((await firstViolation(half, 20_000))?.name).toBe("confirmed items stay in the file");
  }, 60_000);

  test("a look at the clock before writing does not help", async () => {
    const checked = await variant(
      slug,
      "broken",
      [
        `    if (grant.type !== "granted") return false;\n`,
        `    if (grant.type !== "granted") return false;\n    const until = env.monotonic() + LEASE;\n`,
      ],
      [
        `    const items = [...file.items, item];\n`,
        `    if (env.monotonic() >= until) return false;\n    const items = [...file.items, item];\n`,
      ],
    );
    expect((await firstViolation(checked, 20_000))?.name).toBe("confirmed items stay in the file");
  }, 60_000);
});

test("last write wins: the confirmed write has the lower stamp, and nobody kept it", async () => {
  const { broken, fixed } = await pinned("last-write-wins");
  const stamp = (from: string) =>
    (sends(broken, "store", from)[0]!.msg as { copy: { stamp: { time: number } } }).copy.stamp.time;
  expect(stamp("b")).toBeLessThan(stamp("a"));
  expect(answer(broken, "op2")).toBe(null); // confirmed
  for (const node of ["a", "b", "c"]) {
    expect(states<{ value: string }>(broken, node).at(-1)!.state.value).toBe("v1");
  }
  expect(answer(broken, "op3")).toBe("v1");
  expect(answer(fixed, "op3")).toBe("v2");
});

test("last write wins: without clock faults the broken version is fine", async () => {
  const { broken } = exhibit("last-write-wins");
  const { clock: _, ...faults } = broken.faults;
  expect(await firstViolation({ ...broken, faults }, 1000)).toBe(null);
});

test("read without write-back: two reads in a row, the second returns the older value", async () => {
  const { broken, fixed } = await pinned("read-without-write-back");
  const [write, first, second] = broken.history;
  expect(write).toMatchObject({ status: "ok" });
  expect(first).toMatchObject({ status: "ok", output: "v1" });
  expect(second).toMatchObject({ status: "ok", output: null });
  expect(second!.start).toBeGreaterThan(first!.end!);
  expect(write!.end!).toBeGreaterThan(second!.end!);
  expect(answer(fixed, "op3")).toBe("v1");
});

test("truncation: the follower cut off m1 itself, and became leader before it got it back", async () => {
  const { broken, fixed } = await pinned("truncate-to-high-watermark");
  const logs = states<Kafka & { role: "leader" }>(broken, "broker2");
  const restarted = logs.filter(({ t }) => t >= at(broken, "crash", "broker2"));
  // The restart itself lost nothing.
  expect(restarted[0]!.state).toMatchObject({ role: "starting", highWatermark: 0 });
  expect(restarted[0]!.state.log).toHaveLength(1);
  const cut = restarted.find(({ state }) => state.log.length === 0)!;
  expect(cut.state.role).toBe("follower");
  expect(logs.at(-1)!.state).toMatchObject({ role: "leader", epoch: 2, log: [] });
  expect(broken.history[0]!.end!).toBeLessThan(cut.t);

  const last = states<Kafka & { role: "leader" }>(fixed, "broker2").at(-1)!.state;
  expect(last.role).toBe("leader");
  expect(last.log.map((entry) => entry.text)).toEqual(["m1"]);
});

describe("truncation, KIP-279", () => {
  // With KIP-101 alone, the leader answers for an epoch it does not know with an offset from
  // another one, and the follower keeps entries that differ from the leader's.
  const slug = "truncate-to-high-watermark";
  const harsh = {
    settle: 500,
    faults: {
      crash: { max: 6, restartAfter: [5, 150], disk: ["keep"] },
      pause: { max: 4, duration: [20, 150] },
    },
    eventually: {
      "the logs agree": ({ nodes }) => {
        const [a, b] = [nodes.broker1!.state as Kafka, nodes.broker2!.state as Kafka];
        if (a?.role === "controller" || b?.role === "controller") return true;
        if (a === null || b === null || a.epoch !== b.epoch) return true;
        const length = Math.min(a.log.length, b.log.length);
        const [x, y] = [a, b].map(({ log }) => JSON.stringify(log.slice(0, length)));
        return x === y || `${x} is not ${y}`;
      },
    },
  } satisfies Partial<AnyScenario>;

  test("the logs diverge without it", async () => {
    const kip101 = await variant(
      slug,
      "fixed",
      ["of, offset });", "of: msg.of, offset });"],
      ["truncated = (log.at(-1)?.epoch ?? 0) === msg.of;", "truncated = true;"],
    );
    expect((await firstViolation({ ...kip101, ...harsh }, 1000))?.name).toBe("the logs agree");
  }, 60_000);

  test("and not with it", async () => {
    expect(await firstViolation({ ...exhibit(slug).fixed, ...harsh }, 1000)).toBe(null);
  }, 60_000);
});

test("two-phase commit: stock voted yes, the commit was decided, then stock aborted", async () => {
  const { broken, fixed } = await pinned("two-phase-commit-abort");
  const vote = sends(broken, "vote", "stock")[0]!;
  expect(vote.msg).toMatchObject({ yes: true });
  const decided = states<Record<string, string>>(broken, "coordinator").find(
    ({ state }) => state.order1 === "committed",
  )!;
  const aborted = states<Record<string, string>>(broken, "stock").find(
    ({ state }) => state.order1 === "aborted",
  )!;
  expect(vote.t).toBeLessThan(decided.t);
  expect(decided.t).toBeLessThan(aborted.t);
  // The fixed version waits until the network is back, and asks.
  expect(sends(fixed, "inquire", "stock").length).toBeGreaterThan(1);
  expect(states<Record<string, string>>(fixed, "stock").at(-1)!.state.order1).toBe("committed");
});

test("paxos: b promised 5, forgot it, and accepted 3", async () => {
  const { broken, fixed } = await pinned("paxos-forgotten-promise");
  type S = { promised: number; accepted: { number: number } | null };
  const b = states<S>(broken, "b");
  const promised = b.find(({ state }) => state.promised === 5)!;
  const accepted = b.find(({ state }) => state.accepted?.number === 3)!;
  const boot = broken.events.findLast((e) => e.kind === "boot" && e.node === "b")!;
  expect(promised.t).toBeLessThan(boot.t);
  expect(boot.t).toBeLessThan(accepted.t);
  // Its answer to c was honest at the time, and c relied on it.
  expect(sends(broken, "promise", "b", "c")[0]!.msg).toMatchObject({ number: 5, accepted: null });
  expect([answer(broken, "op1"), answer(broken, "op2")]).toEqual(["v1", "v2"]);
  expect(states<S>(fixed, "b").some(({ state }) => state.accepted?.number === 3)).toBe(false);
});

describe("raft", () => {
  /** The first state in which a server leads a term. */
  function leaders(trace: Trace) {
    const found = new Map<string, { node: string; t: number; term: number }>();
    for (const e of trace.events) {
      if (e.kind !== "observe") continue;
      const { role, term } = e.state as Raft;
      const key = `${e.node} ${term}`;
      if (role === "leader" && !found.has(key)) found.set(key, { node: e.node!, t: e.t, term });
    }
    return [...found.values()];
  }
  const texts = (state: Raft) =>
    state.log.map(({ term, command }) => [
      term,
      command.type === "write" ? command.value : command.type,
    ]);

  test("forgotten vote: s2 votes twice in term 1, with a restart in between", async () => {
    const { broken, fixed } = await pinned("raft-forgotten-vote");
    const votes = (trace: Trace) =>
      sends(trace, "vote", "s2").filter((e) => {
        const msg = e.msg as { granted: boolean; term: number };
        return msg.granted && msg.term === 1;
      });
    expect(votes(broken).map((e) => e.to)).toEqual(["s1", "s3"]);
    const crash = at(broken, "crash", "s2");
    expect(votes(broken)[0]!.t).toBeLessThan(crash);
    expect(votes(broken)[1]!.t).toBeGreaterThan(crash);
    expect(votes(fixed).map((e) => e.to)).toEqual(["s1"]);
  });

  test("figure 8: a leader of term 4 commits an entry of term 1, a later leader replaces it", async () => {
    const { broken, fixed } = await pinned("raft-figure-8");
    expect(leaders(broken).map(({ node, term }) => [node, term])).toEqual([
      ["s1", 1],
      ["s2", 2],
      ["s1", 4],
      ["s2", 6],
    ]);
    const early = states<Raft>(broken, "s1").find(({ state }) => state.commitIndex === 2)!.state;
    expect(early.term).toBe(4);
    expect(texts(early)[1]).toEqual([1, "v1"]);
    const last = states<Raft>(broken, "s2").at(-1)!.state;
    expect(last.commitIndex).toBeGreaterThanOrEqual(2);
    expect(texts(last)[1]).toEqual([2, "nothing"]);
    // The correct leader has the same copies in the same place, and waits.
    const waiting = states<Raft>(fixed, "s1").filter(({ state }) => state.term === 4);
    expect(waiting.length).toBeGreaterThan(0);
    expect(Math.max(...waiting.map(({ state }) => state.commitIndex))).toBe(1);
  });

  test("stale read: s1 answers after s2 was elected and confirmed a write", async () => {
    const { broken, fixed } = await pinned("raft-stale-read");
    const [, s2] = leaders(broken);
    expect(s2).toMatchObject({ node: "s2", term: 2 });
    const [write, read] = broken.history;
    expect(s2!.t).toBeLessThan(write!.end!);
    expect(write!.end!).toBeLessThan(read!.start);
    const reply = sends(broken, "value", "s1")[0]!;
    const before = states<Raft>(broken, "s1").findLast(({ t }) => t <= reply.t)!.state;
    expect(before).toMatchObject({ role: "leader", term: 1 });
    expect(answer(broken, "op2")).toBe(null);
    expect(answer(fixed, "op2")).toBe("no answer");
  });

  test("membership change: both leaders have a majority, and the majorities do not overlap", async () => {
    const { broken, fixed } = await pinned("raft-membership-change");
    const final = (node: string) => states<Raft>(broken, node).at(-1)!.state;
    expect(final("s1").members).toEqual(["s1", "s2", "s4"]);
    expect(final("s4").members).toEqual(["s1", "s3", "s4"]);
    expect(texts(final("s2"))).toEqual(texts(final("s1")));
    expect(texts(final("s3"))).toEqual(texts(final("s4")));
    // The second change began before its leader had committed anything of its own term.
    const start = states<Raft>(broken, "s1").find(({ state }) => state.members.length === 3)!.state;
    expect(start.log[start.commitIndex - 1]!.term).toBeLessThan(start.term);
    expect(answer(broken, "op2")).toBe("done");
    expect(answer(fixed, "op2")).toBe("refused");
  });
});
