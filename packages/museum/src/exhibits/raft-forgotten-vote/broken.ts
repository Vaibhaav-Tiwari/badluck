// Generated from src/raft/raft.ts by scripts/generate.ts. Do not edit.
import type { Env } from "badluck";
import type { Command, Entry, Message, State } from "../../raft/scenario.ts";

const HEARTBEAT = 40; // ms between two rounds of messages from a leader
const ELECTION_TIMEOUT = 100; // ms without a leader until a server stands for election, up to twice

/** One Raft server that keeps a single value. Section numbers refer to the extended Raft paper. */
export async function raft(env: Env<Message, State>) {
  // On disk. Entries are counted from 1, so entry i is log[i - 1].
  let { term, votedFor, log } = lastState((await env.disk.read("journal")) ?? "");

  // In memory, rebuilt after a restart
  let role: "follower" | "candidate" | "leader" = "follower";
  let leader: string | null = null; // where to send clients
  let commitIndex = 0; // entries up to here are final and have been applied
  let value: string | null = null; // the state machine
  let votes = new Set<string>();

  // Used by the leader
  let nextIndex = new Map<string, number>(); // the entry to send next
  let matchIndex = new Map<string, number>(); // entries up to here are on that server's disk
  let round = 0; // counts rounds of messages to all followers
  let answered = new Map<string, number>(); // the last round each follower has answered
  let writers = new Map<number, string>(); // clients waiting for an entry to be committed
  let readers: { client: string; round: number }[] = []; // clients waiting for a value

  function publish() {
    env.observe({ role, term, votedFor, log, commitIndex, value, members: members() });
  }

  // Disk ----------------------------------------------------------------------------------------

  let written = "";
  let durable = Promise.resolve();

  /** Resolves when the present state is on the disk. No message may depend on it before that. */
  function save(): Promise<void> {
    publish();
    const state = JSON.stringify({ term, log });
    if (state !== written) {
      written = state;
      durable = env.disk.append("journal", `\n${state}`).then(() => env.disk.fsync("journal"));
    }
    return durable;
  }

  // Log and membership --------------------------------------------------------------------------

  function termAt(index: number): number {
    return log[index - 1]?.term ?? 0;
  }

  function lastMembership(): number {
    return log.findLastIndex((entry) => entry.command.type === "members") + 1;
  }

  /** The newest membership in the log counts, whether it is committed or not. */
  function members(): readonly string[] {
    const command = log[lastMembership() - 1]?.command;
    return command?.type === "members" ? command.members : env.nodes;
  }

  /** Whether this server knows that the others can do without it. */
  function isRemoved(): boolean {
    return commitIndex >= lastMembership() && !members().includes(env.id);
  }

  function isMajority(test: (server: string) => boolean): boolean {
    return members().filter(test).length > members().length / 2;
  }

  // Elections (5.2) -----------------------------------------------------------------------------

  let electionTimer = env.setTimer(0, () => {});
  let heardFromLeader = Number.NEGATIVE_INFINITY;

  function hasLeader(): boolean {
    return role === "leader" || env.monotonic() < heardFromLeader + ELECTION_TIMEOUT;
  }

  function restartElectionTimer() {
    electionTimer.cancel();
    electionTimer = env.setTimer(ELECTION_TIMEOUT * (1 + env.random()), standForElection);
  }

  async function standForElection() {
    restartElectionTimer();
    if (role === "leader" || isRemoved()) return;
    role = "candidate";
    leader = null;
    term += 1;
    votedFor = env.id;
    votes = new Set([env.id]);
    const request = {
      type: "request-vote" as const,
      term,
      lastIndex: log.length,
      lastTerm: termAt(log.length),
    };
    await save();
    for (const server of members()) if (server !== env.id) env.send(server, request);
    if (request.term === term) countVotes();
  }

  function countVotes() {
    if (role === "candidate" && isMajority((server) => votes.has(server))) lead();
  }

  function lead() {
    role = "leader";
    leader = env.id;
    nextIndex = new Map(env.nodes.map((server) => [server, log.length + 1]));
    matchIndex = new Map();
    answered = new Map();
    void sendHeartbeats();
    // Entries of earlier terms can only be committed together with one of this term (5.4.2), so
    // add one that does nothing.
    void append({ type: "nothing" });
  }

  function becomeFollower(newTerm: number) {
    if (newTerm > term) {
      term = newTerm;
      votedFor = null;
    }
    role = "follower";
    // Clients of a deposed leader get no answer: what they asked for may still happen.
    writers = new Map();
    readers = [];
  }

  // Leading (5.3) -------------------------------------------------------------------------------

  async function sendHeartbeats() {
    const started = term;
    while (role === "leader" && term === started) {
      sendToAll();
      await env.sleep(HEARTBEAT);
    }
  }

  function sendToAll() {
    round += 1;
    for (const server of members()) if (server !== env.id) sendEntries(server);
  }

  /**
   * Sends the next entry, if there is one. One at a time is slow but simple. The entry before it
   * tells whether the logs agree.
   */
  function sendEntries(server: string) {
    const previous = nextIndex.get(server)! - 1;
    env.send(server, {
      type: "append",
      term,
      round,
      previousIndex: previous,
      previousTerm: termAt(previous),
      entries: log.slice(previous, previous + 1),
      commitIndex,
    });
  }

  async function append(command: Command) {
    log = [...log, { term, command }];
    const [index, started] = [log.length, term];
    await save();
    if (role !== "leader" || term !== started) return;
    matchIndex.set(env.id, index);
    advanceCommitIndex();
  }

  function advanceCommitIndex() {
    for (let index = log.length; index > commitIndex; index--) {
      // An entry of an earlier term can still be replaced, even if a majority has it (5.4.2).
      if (termAt(index) !== term) return;
      if (isMajority((server) => (matchIndex.get(server) ?? 0) >= index)) return commit(index);
    }
  }

  function commit(index: number) {
    while (commitIndex < index) {
      commitIndex += 1;
      const { command } = log[commitIndex - 1]!;
      if (command.type === "write") value = command.value;
      const client = writers.get(commitIndex);
      if (client !== undefined) env.send(client, { type: "done" });
    }
    publish();
    answerReaders();
    // A leader that has removed itself stays until this moment (dissertation, 4.2.2).
    if (role === "leader" && isRemoved()) becomeFollower(term);
  }

  // Clients (8) ---------------------------------------------------------------------------------

  function answerReaders() {
    // Until an entry of its own term is committed, a leader may not know the latest commits.
    if (role !== "leader" || termAt(commitIndex) !== term) return;
    readers = readers.filter((reader) => {
      // Somebody else may lead by now. If a majority still answered after the read came in, then
      // nobody else had been elected at that point.
      if (!isMajority((s) => s === env.id || (answered.get(s) ?? 0) >= reader.round)) return true;
      env.send(reader.client, { type: "value", value });
      return false;
    });
  }

  function changeMembers(client: string, change: { add?: string; remove?: string }) {
    const without = members().filter((server) => server !== change.remove && server !== change.add);
    const next = change.add === undefined ? without : [...without, change.add].sort();
    const refused =
      next.length === 0 ||
      next.length === members().length ||
      // One change at a time: majorities of old and new members must overlap.
      lastMembership() > commitIndex ||
      // An earlier leader may have begun another change that this one has never heard of. It is
      // out of the running once an entry of this term is committed.
      termAt(commitIndex) !== term;
    if (refused) return env.send(client, { type: "refused" });
    writers.set(log.length + 1, client);
    return append({ type: "members", members: next });
  }

  // Messages ------------------------------------------------------------------------------------

  env.onMessage(async (from, msg) => {
    // A server that was removed may not know it, and would depose one leader after the other
    // (dissertation, 4.2.3).
    if (msg.type === "request-vote" && hasLeader()) return;
    if ("term" in msg && msg.term > term) becomeFollower(msg.term);

    switch (msg.type) {
      case "request-vote": {
        // Vote once per term, and only for a server whose log is at least as complete (5.4.1).
        const lastTerm = termAt(log.length);
        const isComplete =
          msg.lastTerm > lastTerm || (msg.lastTerm === lastTerm && msg.lastIndex >= log.length);
        const isFree = votedFor === null || votedFor === from;
        const granted = msg.term === term && isFree && isComplete;
        if (granted) {
          votedFor = from;
          restartElectionTimer();
        }
        const reply: Message = { type: "vote", term, granted };
        await save();
        return env.send(from, reply);
      }

      case "vote":
        if (msg.term !== term || !msg.granted) return;
        votes.add(from);
        return countVotes();

      case "append": {
        const reply = { type: "appended" as const, term, round: msg.round, ok: false, index: 0 };
        if (msg.term === term) {
          becomeFollower(term);
          leader = from;
          heardFromLeader = env.monotonic();
          restartElectionTimer();
          const { previousIndex, previousTerm, entries } = msg;
          reply.index = previousIndex;
          if (previousIndex <= log.length && termAt(previousIndex) === previousTerm) {
            reply.ok = true;
            for (const entry of entries) {
              reply.index += 1;
              // Entries that contradict the leader's go, along with all that follow them.
              if (termAt(reply.index) !== entry.term) {
                log = [...log.slice(0, reply.index - 1), entry];
              }
            }
            commit(Math.min(msg.commitIndex, reply.index));
          }
        }
        await save();
        return env.send(from, reply);
      }

      case "appended": {
        if (role !== "leader" || msg.term !== term) return;
        answered.set(from, Math.max(answered.get(from) ?? 0, msg.round));
        answerReaders();
        const known = matchIndex.get(from) ?? 0;
        if (msg.ok) {
          matchIndex.set(from, Math.max(known, msg.index));
          nextIndex.set(from, Math.max(known, msg.index) + 1);
          advanceCommitIndex();
        } else {
          // The logs differ before that point. Go back one entry.
          nextIndex.set(from, Math.max(known + 1, Math.min(nextIndex.get(from)!, msg.index)));
        }
        return;
      }

      case "write":
      case "read":
      case "add":
      case "remove":
        if (role !== "leader") return env.send(from, { type: "not-leader", leader });
        if (msg.type === "add") return changeMembers(from, { add: msg.server });
        if (msg.type === "remove") return changeMembers(from, { remove: msg.server });
        if (msg.type === "write") {
          writers.set(log.length + 1, from);
          return append({ type: "write", value: msg.value });
        }
        sendToAll();
        readers.push({ client: from, round });
        return answerReaders();
    }
  });
  restartElectionTimer();
  publish();
}

/** The last complete line of the journal. A crash may have cut one short. */
function lastState(journal: string): { term: number; votedFor: string | null; log: Entry[] } {
  for (const line of journal.split("\n").reverse()) {
    if (line.endsWith("}")) {
      try {
        return { votedFor: null, ...JSON.parse(line) };
      } catch {}
    }
  }
  return { term: 0, votedFor: null, log: [] };
}
