import type { Exhibit } from "./exhibit.ts";
import { lastWriteWins } from "./exhibits/last-write-wins/index.ts";
import { lockWithoutFencing } from "./exhibits/lock-without-fencing/index.ts";
import { paxosForgottenPromise } from "./exhibits/paxos-forgotten-promise/index.ts";
import { raftFigure8 } from "./exhibits/raft-figure-8/index.ts";
import { raftForgottenVote } from "./exhibits/raft-forgotten-vote/index.ts";
import { raftMembershipChange } from "./exhibits/raft-membership-change/index.ts";
import { raftStaleRead } from "./exhibits/raft-stale-read/index.ts";
import { readWithoutWriteBack } from "./exhibits/read-without-write-back/index.ts";
import { renameWithoutFsync } from "./exhibits/rename-without-fsync/index.ts";
import { truncateToHighWatermark } from "./exhibits/truncate-to-high-watermark/index.ts";
import { twoPhaseCommitAbort } from "./exhibits/two-phase-commit-abort/index.ts";
import { walAckBeforeFsync } from "./exhibits/wal-ack-before-fsync/index.ts";

export type { Exhibit } from "./exhibit.ts";

/** Easier ones first within each room. */
export const exhibits: readonly Exhibit[] = [
  walAckBeforeFsync,
  renameWithoutFsync,
  lockWithoutFencing,
  lastWriteWins,
  readWithoutWriteBack,
  truncateToHighWatermark,
  twoPhaseCommitAbort,
  paxosForgottenPromise,
  raftForgottenVote,
  raftFigure8,
  raftStaleRead,
  raftMembershipChange,
];
