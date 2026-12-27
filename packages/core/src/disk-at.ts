import { type DiskFile, DiskImage, type PendingDiskOp } from "./disk-image.ts";
import { hash32 } from "./random.ts";
import type { DiskOp, Trace } from "./types.ts";

/** Reconstructs a node's disk as it was right after the given event, sorted by path. */
export function diskAt(trace: Trace, node: string, event: number): DiskFile[] {
  const image = new DiskImage();
  const pending = new Map<number, PendingDiskOp>();
  for (const e of trace.events) {
    if (e.id > event) break;
    if (e.node !== node) continue;
    if (e.kind === "disk") {
      pending.set(e.id, image.begin(e as DiskOp));
    } else if (e.kind === "disk-done") {
      const op = pending.get(e.cause!);
      if (op !== undefined) image.complete(op);
      pending.delete(e.cause!);
    } else if (e.kind === "crash") {
      image.crash(e.disk, crashSeed(trace.plan.seed, e.fault));
      pending.clear();
    }
  }
  return image.files();
}

/** Seed for what a torn crash leaves behind. Depends on nothing but the plan seed and the fault. */
export function crashSeed(seed: number, fault: string): number {
  return hash32(seed, `crash/${fault}`);
}
