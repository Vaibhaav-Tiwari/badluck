import type { Trace } from "badluck";
import { firstDivergence } from "./divergence.ts";
import type { Edit } from "./edits.ts";
import { makeScale, type Scale, type ScaleMode } from "./scale.ts";
import { indexTrace, lastAtMost, type TraceIndex } from "./trace-index.ts";
import { clampView, reveal, type View } from "./view.ts";

/** One trace, ready to be looked at. */
export interface Recording {
  trace: Trace;
  index: TraceIndex;
  scales: Record<ScaleMode, Scale>;
}

export function record(trace: Trace): Recording {
  return {
    trace,
    index: indexTrace(trace),
    scales: { even: makeScale(trace, "even"), true: makeScale(trace, "true") },
  };
}

export type Side = "original" | "branch";

export interface Branch {
  recording: Recording;
  edits: Edit[];
  /** First event that differs; `null` if the change made no difference at all. */
  divergence: number | null;
}

/** Everything about what is on the screen. The trace itself never changes. */
export interface Session {
  original: Recording;
  branch: Branch | null;
  /** Which of the two the inspector and the keyboard are about. */
  active: Side;
  cursor: Record<Side, number>;
  /** Whether only the causal past of the cursor is shown in full. */
  past: boolean;
  mode: ScaleMode;
  view: View;
  /** What to go back to when the branch is closed. */
  saved: Pick<Session, "cursor" | "past" | "mode" | "view"> | null;
}

export type Action =
  | { type: "goto"; event: number; past?: boolean; side?: Side }
  | { type: "step"; by: number }
  | { type: "step-in-lane"; by: 1 | -1 }
  | { type: "change-lane"; by: 1 | -1 }
  | { type: "cause" }
  | { type: "past"; on: boolean }
  | { type: "mode"; mode: ScaleMode }
  | { type: "view"; view: View }
  | { type: "fit" }
  | { type: "branch"; trace: Trace; edits: Edit[] }
  | { type: "close-branch" }
  | { type: "activate"; side: Side };

export function openSession(trace: Trace, at: "start" | "end" = "end"): Session {
  const original = record(trace);
  const cursor = at === "end" ? trace.events.length - 1 : 0;
  return {
    original,
    branch: null,
    active: "original",
    cursor: { original: cursor, branch: cursor },
    past: false,
    mode: "even",
    view: { from: 0, span: original.scales.even.width },
    saved: null,
  };
}

export function recordingOf(session: Session, side: Side = session.active): Recording {
  return side === "branch" && session.branch !== null ? session.branch.recording : session.original;
}

/** Width both diagrams share, so that they can be compared by looking up and down. */
export function widthOf(session: Session, mode: ScaleMode = session.mode): number {
  return Math.max(
    session.original.scales[mode].width,
    session.branch?.recording.scales[mode].width ?? 0,
  );
}

export function reduce(session: Session, action: Action): Session {
  const recording = recordingOf(session);
  const { events } = recording.trace;
  const at = session.cursor[session.active];
  switch (action.type) {
    case "goto": {
      const target = action.side ?? session.active;
      const active = target === "branch" && session.branch === null ? "original" : target;
      return move({ ...session, active, past: action.past ?? session.past }, action.event);
    }
    case "step":
      return move(session, at + action.by);
    case "step-in-lane": {
      const lane = events[at]!.node;
      let id = at + action.by;
      while (events[id] !== undefined && events[id]!.node !== lane) id += action.by;
      return events[id] === undefined ? session : move(session, id);
    }
    case "change-lane": {
      const { lanes, laneIndex } = recording.index;
      const here = events[at]!.node;
      let next =
        here === null ? (action.by > 0 ? 0 : lanes.length - 1) : laneIndex.get(here)! + action.by;
      while (lanes[next] !== undefined && lanes[next]!.events.length === 0) next += action.by;
      const lane = lanes[next];
      if (lane === undefined) return session;
      return move(session, lane.events[Math.max(0, lastAtMost(lane.events, at))]!);
    }
    case "cause": {
      const { cause, prev } = events[at]!;
      return move(session, cause ?? prev ?? at);
    }
    case "past":
      return { ...session, past: action.on };
    case "mode": {
      if (action.mode === session.mode) return session;
      const width = widthOf(session, action.mode);
      const share = session.view.span / widthOf(session);
      const changed = {
        ...session,
        mode: action.mode,
        view: clampView({ from: 0, span: share * width }, width),
      };
      return move(changed, at);
    }
    case "view":
      return { ...session, view: clampView(action.view, widthOf(session)) };
    case "fit":
      return { ...session, view: { from: 0, span: widthOf(session) } };
    case "branch": {
      const recorded = record(action.trace);
      const divergence = firstDivergence(session.original.trace, action.trace);
      const { cursor, past, mode, view } = session;
      const saved = session.saved ?? { cursor, past, mode, view };
      const opened: Session = {
        ...session,
        branch: { recording: recorded, edits: action.edits, divergence },
        active: "branch",
        past: false,
        saved,
      };
      const width = widthOf(opened);
      // Show all of it: the point of a what-if is how it ends.
      return move(
        { ...opened, view: { from: 0, span: width } },
        divergence ?? action.trace.events.length - 1,
      );
    }
    case "close-branch":
      if (session.branch === null) return session;
      return { ...session, ...session.saved, branch: null, active: "original", saved: null };
    case "activate":
      if (action.side === session.active || session.branch === null) return session;
      return { ...session, active: action.side };
  }
}

function move(session: Session, event: number): Session {
  const { active, branch } = session;
  const recording = recordingOf(session);
  const last = recording.trace.events.length - 1;
  // Not a number can only come from a caller's mistake, but must not leave the trace either.
  const target = Math.max(0, Math.min(last, Math.round(event) || 0));
  const cursor = { ...session.cursor, [active]: target };
  if (branch !== null) {
    const other = active === "branch" ? "original" : "branch";
    cursor[other] = counterpart(recording.trace, recordingOf(session, other).trace, branch, target);
  }
  const x = recording.scales[session.mode].ofEvent(target);
  return { ...session, cursor, view: reveal(session.view, x, widthOf(session)) };
}

/** The same event while both traces agree, and the same moment afterwards. */
function counterpart(from: Trace, to: Trace, branch: Branch, event: number): number {
  const last = to.events.length - 1;
  if (branch.divergence === null || event < branch.divergence) return Math.min(event, last);
  const { t } = from.events[event]!;
  // The last event they share. What the other did instead may only come later.
  let id = Math.max(0, Math.min(branch.divergence - 1, last));
  while (id < last && to.events[id + 1]!.t <= t) id++;
  return id;
}
