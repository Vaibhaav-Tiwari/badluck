import { diskAt, type Json, type Trace } from "badluck";
import { useMemo } from "preact/hooks";
import { formatTime } from "../model/describe.ts";
import type { NodeAt, TraceIndex } from "../model/trace-index.ts";
import { DiskView, StateView } from "./StateView.tsx";

/** Every node as it was right after the event at the cursor. */
export function Nodes({ index, cursor }: { index: TraceIndex; cursor: number }) {
  const { trace } = index;
  const withDisk = useMemo(
    () => new Set(trace.events.flatMap((e) => (e.kind === "disk" ? (e.node ?? []) : []))),
    [trace],
  );
  const { t, node } = trace.events[cursor]!;
  return (
    <section class="nodes" aria-label="Nodes">
      <h3>
        Nodes at <span class="figure">{formatTime(t)}</span>
      </h3>
      <div class="node-list">
        {index.lanes
          .filter((lane) => lane.kind === "node")
          .map(({ id }) => (
            <Node
              key={id}
              id={id}
              at={index.nodeAt(id, cursor)}
              trace={trace}
              cursor={cursor}
              here={id === node}
              disk={withDisk.has(id)}
            />
          ))}
      </div>
    </section>
  );
}

interface NodeProps {
  id: string;
  at: NodeAt;
  trace: Trace;
  cursor: number;
  here: boolean;
  disk: boolean;
}

function Node({ id, at, trace, cursor, here, disk }: NodeProps) {
  const { up, paused, incarnation, state, observed, before } = at;
  const stateOf = (event: number | null) => {
    const e = event === null ? null : trace.events[event];
    return e?.kind === "observe" ? e.state : undefined;
  };
  // A change is news only at the moment it happens.
  const fresh = observed !== null && trace.events[observed]!.t === trace.events[cursor]!.t;
  const old: Json | undefined = fresh ? stateOf(before) : state;
  return (
    <article class="node" data-node={id} data-here={here}>
      <h4>
        <span>{id}</span>{" "}
        <span class="status" data-status={up ? (paused ? "frozen" : "up") : "down"}>
          {up ? (paused ? "frozen" : "up") : "down"}
          {incarnation > 0 && `, life ${incarnation + 1}`}
        </span>
      </h4>
      {observed === null ? (
        <p class="note">{up ? "No state published yet" : "Memory lost"}</p>
      ) : (
        <StateView before={old} after={state} />
      )}
      {disk && <DiskView files={diskAt(trace, id, cursor)} />}
    </article>
  );
}
