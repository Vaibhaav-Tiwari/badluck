import type { CrashDisk, Trace } from "badluck";
import { useId, useState } from "preact/hooks";
import {
  describeFault,
  describeKey,
  describeOp,
  describeOutcome,
  formatTime,
} from "../model/describe.ts";
import { addFault, type Edit, hasHealed, justAfter, type NewFault } from "../model/edits.ts";
import type { EventOf, TraceIndex } from "../model/trace-index.ts";

interface Props {
  index: TraceIndex;
  cursor: number;
  busy: boolean;
  onEdit: (edit: Edit) => void;
}

/** Changes to the run that make sense at the event under the cursor. */
export function WhatIf({ index, cursor, busy, onEdit }: Props) {
  const { trace } = index;
  const event = trace.events[cursor]!;
  const healed = hasHealed(trace, cursor);
  const position = index.messageOf.get(cursor);
  const message = position === undefined ? null : index.messages[position]!;
  const isNode =
    event.node !== null && index.lanes[index.laneIndex.get(event.node)!]!.kind === "node";
  const add = (fault: NewFault) => onEdit(addFault(trace.plan, fault));

  return (
    <section class="what-if" aria-label="What if">
      <h3>What if</h3>
      {healed && (
        <p class="note">
          Bad luck has ended by {formatTime(event.t)}: the world heals before the final checks. Go
          back to an earlier event to change something.
        </p>
      )}
      {!healed && message !== null && (
        <MessageEdits
          key={message.key}
          name={describeKey(message.key)}
          outcome={describeOutcome(trace, message)}
          faults={(trace.events[message.send] as EventOf<"send">).faults.length}
          busy={busy}
          onEdit={(kind, by) =>
            add(
              kind === "delay"
                ? { kind, message: message.key, by }
                : kind === "duplicate"
                  ? { kind, message: message.key, by }
                  : { kind, message: message.key },
            )
          }
        />
      )}
      {!healed && isNode && (
        <NodeEdits
          key={event.node}
          node={event.node!}
          t={event.t}
          up={index.nodeAt(event.node!, cursor).up}
          busy={busy}
          onEdit={(fault) => add({ ...fault, node: event.node!, at: justAfter(trace, cursor) })}
        />
      )}
      {!healed && message === null && !isNode && (
        <p class="note">Pick a message or something a node does, and change it.</p>
      )}
    </section>
  );
}

function MessageEdits({
  name,
  outcome,
  faults,
  busy,
  onEdit,
}: {
  name: string;
  outcome: string;
  faults: number;
  busy: boolean;
  onEdit: (kind: "drop" | "delay" | "duplicate", by: number) => void;
}) {
  const [by, setBy] = useState(20);
  const id = useId();
  return (
    <fieldset disabled={busy}>
      <legend>{name}</legend>
      <p class="note">
        It {outcome}
        {faults > 0 && ", because of the plan"}.
      </p>
      <div class="edits">
        <button type="button" data-edit="drop" onClick={() => onEdit("drop", 0)}>
          Lose it
        </button>
        <button type="button" data-edit="delay" onClick={() => onEdit("delay", by)}>
          Delay it
        </button>
        <button type="button" data-edit="duplicate" onClick={() => onEdit("duplicate", by)}>
          Deliver it twice
        </button>
        <Milliseconds id={id} label="by" value={by} onChange={setBy} />
      </div>
    </fieldset>
  );
}

type NodeFault =
  | { kind: "crash"; restartAfter: number | null; disk: CrashDisk }
  | { kind: "pause"; duration: number };

function NodeEdits({
  node,
  t,
  up,
  busy,
  onEdit,
}: {
  node: string;
  t: number;
  up: boolean;
  busy: boolean;
  onEdit: (fault: NodeFault) => void;
}) {
  const [disk, setDisk] = useState<CrashDisk>("lose-unsynced");
  const [length, setLength] = useState(20);
  const id = useId();
  if (!up) return <p class="note">{node} is down already.</p>;
  return (
    <fieldset disabled={busy}>
      <legend>
        {node}, right after {formatTime(t)}
      </legend>
      <div class="edits">
        <button
          type="button"
          data-edit="crash"
          onClick={() => onEdit({ kind: "crash", restartAfter: length, disk })}
        >
          Crash it
        </button>
        <select
          aria-label="How it crashes"
          value={disk}
          onChange={(e) => setDisk(e.currentTarget.value as CrashDisk)}
        >
          <option value="lose-unsynced">power fails, unsynced data lost</option>
          <option value="torn">power fails mid-write</option>
          <option value="keep">process dies, disk intact</option>
        </select>
        <button
          type="button"
          data-edit="pause"
          onClick={() => onEdit({ kind: "pause", duration: length })}
        >
          Freeze it
        </button>
        <Milliseconds id={id} label="for" value={length} onChange={setLength} />
      </div>
    </fieldset>
  );
}

function Milliseconds({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <span class="ms">
      <label for={id}>{label}</label>{" "}
      <input
        id={id}
        type="number"
        min="0"
        max="100000"
        step="any"
        value={value}
        onInput={(e) => {
          const next = e.currentTarget.valueAsNumber;
          if (Number.isFinite(next) && next >= 0) onChange(Math.min(100_000, next));
        }}
      />{" "}
      ms
    </span>
  );
}

const MOST_OPS = 6;

/** The plan as a list of misfortunes, each of which can be taken away. */
export function PlanView({
  trace,
  added,
  busy,
  onEdit,
}: {
  trace: Trace;
  added: ReadonlySet<string>;
  busy: boolean;
  onEdit: ((edit: Edit) => void) | null;
}) {
  const { faults, ops, jitter } = trace.plan;
  const { unusedFaults } = trace.stats;
  return (
    <section class="plan" aria-label="Plan">
      <h3>The bad luck in this run</h3>
      {faults.length === 0 ? (
        <p class="note">None. {jitter === "seeded" ? "Message delays still vary." : ""}</p>
      ) : (
        <ul>
          {faults.map((fault) => (
            <li key={fault.id} data-fault={fault.id}>
              <span>
                {describeFault(fault)}
                {added.has(fault.id) && <em> (your doing)</em>}
                {unusedFaults.includes(fault.id) && <em> (had no effect)</em>}
              </span>
              {onEdit !== null && (
                <button
                  type="button"
                  class="small"
                  disabled={busy}
                  aria-label={`Undo it: ${describeFault(fault)}`}
                  onClick={() => onEdit({ kind: "remove-fault", id: fault.id })}
                >
                  Undo it
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {ops.length > 0 && (
        <h4>{ops.length === 1 ? "The one request" : `The ${ops.length} requests`}</h4>
      )}
      <ul>
        {ops.slice(0, MOST_OPS).map((op) => (
          <li key={op.id}>
            <span>{describeOp(op)}</span>
            {onEdit !== null && (
              <button
                type="button"
                class="small"
                disabled={busy}
                aria-label={`Leave it out: ${describeOp(op)}`}
                onClick={() => onEdit({ kind: "remove-op", id: op.id })}
              >
                Leave it out
              </button>
            )}
          </li>
        ))}
      </ul>
      {ops.length > MOST_OPS && <p class="note">and {ops.length - MOST_OPS} more</p>}
      {jitter === "seeded" && faults.length > 0 && (
        <p class="note">Message delays vary too, as seed {trace.plan.seed} has it.</p>
      )}
    </section>
  );
}
