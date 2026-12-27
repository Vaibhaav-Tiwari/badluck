/**
 * The four Raft bugs, each as one edit to the correct implementation in `src/raft/raft.ts`.
 * `pnpm generate` applies them to write the `broken.ts` of each exhibit.
 */
export const raftBugs: Record<string, { find: string; replace: string }> = {
  "raft-forgotten-vote": {
    find: `    const state = JSON.stringify({ term, votedFor, log });
`,
    replace: `    const state = JSON.stringify({ term, log });
`,
  },

  "raft-figure-8": {
    find: `      // An entry of an earlier term can still be replaced, even if a majority has it (5.4.2).
      if (termAt(index) !== term) return;
`,
    replace: "",
  },

  "raft-stale-read": {
    find: `    readers = readers.filter((reader) => {
      // Somebody else may lead by now. If a majority still answered after the read came in, then
      // nobody else had been elected at that point.
      if (!isMajority((s) => s === env.id || (answered.get(s) ?? 0) >= reader.round)) return true;
      env.send(reader.client, { type: "value", value });
      return false;
    });
`,
    replace: `    for (const reader of readers) env.send(reader.client, { type: "value", value });
    readers = [];
`,
  },

  "raft-membership-change": {
    find: `      lastMembership() > commitIndex ||
      // An earlier leader may have begun another change that this one has never heard of. It is
      // out of the running once an entry of this term is committed.
      termAt(commitIndex) !== term;
`,
    replace: `      lastMembership() > commitIndex;
`,
  },
};
