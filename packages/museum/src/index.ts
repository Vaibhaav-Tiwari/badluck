import type { Exhibit } from "./exhibit.ts";
import { walAckBeforeFsync } from "./exhibits/wal-ack-before-fsync/index.ts";

export type { Exhibit } from "./exhibit.ts";

export const exhibits: readonly Exhibit[] = [walAckBeforeFsync];
