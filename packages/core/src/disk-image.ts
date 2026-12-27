import { hash32, Random } from "./random.ts";
import type { CrashDisk, DiskOp } from "./types.ts";

/** One file of a node's disk, as the debugger shows it. */
export interface DiskFile {
  path: string;
  /** What a read returns; `null` if the file only still exists on the platter. */
  current: string | null;
  /** What a `lose-unsynced` crash would leave; `null` if the file would be gone. */
  durable: string | null;
}

/** An operation that has started. */
export interface PendingDiskOp {
  op: DiskOp;
  result: string | null | string[] | undefined;
  /** Why it will be rejected, or `null`. */
  error: string | null;
  /** For syncs: what they cover. */
  inode: Inode | null;
  upTo: number;
}

/** File contents, independent of the names pointing at them. */
interface Inode {
  current: string;
  durable: string;
  /** Changes made to `durable` to get to `current`. */
  unsynced: { seq: number; append: boolean; data: string }[];
}

interface DirChange {
  seq: number;
  /** Name that disappears. */
  unlink: string | null;
  /** Name that appears, or changes owner. */
  link: string | null;
  inode: Inode | null;
}

/**
 * The state of one disk: contents and directory, each with a durable and a buffered side.
 *
 * Changes take effect when an operation begins and syncs when it completes, so a sync covers
 * exactly what was issued before it. Pure data: the engine decides when things happen.
 */
export class DiskImage {
  #dir = new Map<string, Inode>();
  #durableDir = new Map<string, Inode>();
  #journal: DirChange[] = [];
  #seq = 0;

  begin(op: DiskOp): PendingDiskOp {
    const pending: PendingDiskOp = { op, result: undefined, error: null, inode: null, upTo: 0 };
    switch (op.op) {
      case "read":
        pending.result = this.#dir.get(op.path)?.current ?? null;
        break;
      case "write":
      case "append": {
        let inode = this.#dir.get(op.path);
        if (inode === undefined) {
          inode = { current: "", durable: "", unsynced: [] };
          this.#changeDir(null, op.path, inode);
        }
        const append = op.op === "append";
        inode.current = append ? inode.current + op.data : op.data;
        inode.unsynced.push({ seq: ++this.#seq, append, data: op.data });
        break;
      }
      case "rename": {
        const inode = this.#dir.get(op.path);
        if (inode === undefined) pending.error = `rename: no such file: ${op.path}`;
        else if (op.path !== op.to) this.#changeDir(op.path, op.to, inode);
        break;
      }
      case "remove":
        if (this.#dir.has(op.path)) this.#changeDir(op.path, null, null);
        break;
      case "list":
        pending.result = [...this.#dir.keys()].sort();
        break;
      case "fsync": {
        const inode = this.#dir.get(op.path);
        if (inode === undefined) pending.error = `fsync: no such file: ${op.path}`;
        else pending.inode = inode;
        break;
      }
      case "syncDir":
        break;
    }
    pending.upTo = this.#seq;
    return pending;
  }

  complete(pending: PendingDiskOp): void {
    if (pending.op.op === "syncDir") {
      this.#commitDir(pending.upTo);
    } else if (pending.inode !== null) {
      const { inode, upTo } = pending;
      const covered = inode.unsynced.filter((change) => change.seq <= upTo);
      inode.durable = replay(inode.durable, covered);
      inode.unsynced = inode.unsynced.slice(covered.length);
      // Synced contents nobody can find would be useless. Like a journaling file system, the first
      // fsync of a file whose name is not on disk yet also writes the directory.
      if (!isLinked(this.#durableDir, inode)) this.#commitDir(upTo);
    }
  }

  crash(mode: CrashDisk, seed: number): void {
    if (mode === "keep") return;
    if (mode === "torn" && this.#journal.length > 0) {
      const survivors = new Random(seed, "directory").int(0, this.#journal.length);
      if (survivors > 0) this.#commitDir(this.#journal[survivors - 1]!.seq);
    }
    this.#journal = [];
    this.#dir = new Map(this.#durableDir);
    for (const [path, inode] of this.#dir) {
      if (mode === "torn" && inode.unsynced.length > 0) {
        inode.durable = tear(inode, new Random(hash32(seed, "contents"), path));
      }
      inode.current = inode.durable;
      inode.unsynced = [];
    }
  }

  files(): DiskFile[] {
    const paths = [...new Set([...this.#dir.keys(), ...this.#durableDir.keys()])].sort();
    return paths.map((path) => ({
      path,
      current: this.#dir.get(path)?.current ?? null,
      durable: this.#durableDir.get(path)?.durable ?? null,
    }));
  }

  #changeDir(unlink: string | null, link: string | null, inode: Inode | null): void {
    const change = { seq: ++this.#seq, unlink, link, inode };
    applyChange(this.#dir, change);
    this.#journal.push(change);
  }

  #commitDir(upTo: number): void {
    let n = 0;
    while (n < this.#journal.length && this.#journal[n]!.seq <= upTo) {
      applyChange(this.#durableDir, this.#journal[n]!);
      n++;
    }
    this.#journal = this.#journal.slice(n);
  }
}

function applyChange(dir: Map<string, Inode>, change: DirChange): void {
  if (change.unlink !== null) dir.delete(change.unlink);
  if (change.link !== null && change.inode !== null) dir.set(change.link, change.inode);
}

function isLinked(dir: Map<string, Inode>, inode: Inode): boolean {
  for (const other of dir.values()) if (other === inode) return true;
  return false;
}

function replay(contents: string, changes: Inode["unsynced"]): string {
  let out = contents;
  for (const change of changes) out = change.append ? out + change.data : change.data;
  return out;
}

/** Some number of the changes made it, then part of the next one. */
function tear(inode: Inode, random: Random): string {
  const whole = random.int(0, inode.unsynced.length);
  const contents = replay(inode.durable, inode.unsynced.slice(0, whole));
  const next = inode.unsynced[whole];
  if (next === undefined) return contents;
  const length = random.int(-1, next.data.length);
  if (length === -1) return contents; // It had not begun.
  // An in-place write truncates first, so once it has begun the old contents are lost.
  const part = next.data.slice(0, length);
  return next.append ? contents + part : part;
}
