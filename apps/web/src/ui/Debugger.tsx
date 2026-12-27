import type { Trace } from "badluck";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "preact/hooks";
import { causalPast } from "../model/causality.ts";
import {
  describeEdit,
  formatTime,
  isTrouble,
  noCheckFailed,
  sentenceOf,
  unanswered,
} from "../model/describe.ts";
import type { Edit } from "../model/edits.ts";
import {
  type Action,
  openSession,
  recordingOf,
  reduce,
  type Session,
  widthOf,
} from "../model/session.ts";
import { zoomView } from "../model/view.ts";
import { Diagram } from "./Diagram.tsx";
import { prefersReducedMotion } from "./hooks.ts";
import { KeyMap } from "./KeyMap.tsx";
import { EventList, History } from "./Lists.tsx";
import { Nodes } from "./Nodes.tsx";
import { Overview } from "./Overview.tsx";
import { Story } from "./Story.tsx";
import { PlanView, WhatIf } from "./WhatIf.tsx";

export interface DebuggerProps {
  /** Give the component a `key` that changes with the trace. */
  trace: Trace;
  /** Runs the plan again with changes. `null` with a reason if there is no code to run. */
  rerun: ((trace: Trace, edits: Edit[]) => Promise<Trace>) | null;
  noRerun?: string;
  /** Plays once from the start, unless the visitor prefers stillness. */
  autoplay?: boolean;
  /** Told whenever what is shown changes, for example to share it. */
  onShow?: (trace: Trace) => void;
}

/** Seconds a whole run takes to play: under ten for the one on the home page. */
const playTime = (width: number) => Math.min(40, Math.max(6, width / 8));

export function Debugger({ trace, rerun, noRerun, autoplay = false, onShow }: DebuggerProps) {
  const [session, dispatch] = useReducer(reduce, null, () =>
    openSession(trace, autoplay && !prefersReducedMotion() ? "start" : "end"),
  );
  const [playing, setPlaying] = useState(() => autoplay && !prefersReducedMotion());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [keysShown, setKeysShown] = useState(false);
  const root = useRef<HTMLElement>(null);
  const attempt = useRef(0);

  const { branch, active, mode } = session;
  const recording = recordingOf(session);
  const { index, scales } = recording;
  const shown = recording.trace;
  const cursor = session.cursor[active];
  const event = shown.events[cursor]!;
  const last = shown.events.length - 1;

  useEffect(() => onShow?.(shown), [shown, onShow]);

  /** Anything the visitor does takes over from playback. */
  const act = useCallback((action: Action) => {
    setPlaying(false);
    dispatch(action);
  }, []);
  const goto = useCallback((id: number) => act({ type: "goto", event: id }), [act]);

  const now = useRef(session);
  now.current = session;
  useEffect(() => {
    if (!playing) return;
    const scale = recordingOf(now.current).scales[now.current.mode];
    let x = scale.ofEvent(now.current.cursor[now.current.active]);
    let before: number | null = null;
    const speed = scale.width / playTime(scale.width);
    let frame = requestAnimationFrame(function tick(t) {
      x += before === null ? 0 : (Math.min(100, t - before) / 1000) * speed;
      before = t;
      const id = scale.eventAt(x);
      const { cursor, active } = now.current;
      if (id !== cursor[active]) dispatch({ type: "goto", event: id });
      if (id >= recordingOf(now.current).trace.events.length - 1) setPlaying(false);
      else frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, active, mode]);

  const togglePlay = () => {
    if (!playing && cursor === last) dispatch({ type: "goto", event: 0, past: false });
    setPlaying(!playing);
  };

  const edit = async (change: Edit) => {
    if (rerun === null || busy) return;
    setPlaying(false);
    setBusy(true);
    setProblem(null);
    const mine = ++attempt.current;
    // Changes add up while a what-if is being looked at, and start afresh from the original.
    const edits = active === "branch" && branch !== null ? [...branch.edits, change] : [change];
    try {
      const result = await rerun(session.original.trace, edits);
      if (mine === attempt.current) dispatch({ type: "branch", trace: result, edits });
    } catch (error) {
      if (mine === attempt.current) setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    attempt.current++;
    act({ type: "close-branch" });
    setProblem(null);
  };

  const zoom = (factor: number) => {
    const { view } = session;
    const x = scales[mode].ofEvent(cursor);
    const inside = x >= view.from && x <= view.from + view.span;
    const anchor = inside ? (x - view.from) / view.span : 0.5;
    act({ type: "view", view: zoomView(view, factor, anchor, widthOf(session)) });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const typing =
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLInputElement && target.type !== "range");
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    // Buttons keep the keys that press them.
    if (target instanceof HTMLButtonElement && (e.key === " " || e.key === "Enter")) return;
    const press = (name: string) => () =>
      root.current?.querySelector<HTMLButtonElement>(`[data-edit="${name}"]`)?.click();
    const lane = (by: 1 | -1) => () => act({ type: "step-in-lane", by });
    const actions: Record<string, () => void> = {
      ArrowRight: e.shiftKey ? lane(1) : () => act({ type: "step", by: 1 }),
      ArrowLeft: e.shiftKey ? lane(-1) : () => act({ type: "step", by: -1 }),
      ArrowDown: () => act({ type: "change-lane", by: 1 }),
      ArrowUp: () => act({ type: "change-lane", by: -1 }),
      PageDown: () => act({ type: "step", by: 10 }),
      PageUp: () => act({ type: "step", by: -10 }),
      Home: () => goto(0),
      End: () => goto(last),
      " ": togglePlay,
      c: () => act({ type: "cause" }),
      p: () => act({ type: "past", on: !session.past }),
      t: () => act({ type: "mode", mode: mode === "even" ? "true" : "even" }),
      "+": () => zoom(1.6),
      "=": () => zoom(1.6),
      "-": () => zoom(1 / 1.6),
      "0": () => act({ type: "fit" }),
      l: press("drop"),
      d: press("delay"),
      w: press("duplicate"),
      x: press("crash"),
      f: press("pause"),
      o: () => act({ type: "activate", side: active === "branch" ? "original" : "branch" }),
      "?": () => setKeysShown(true),
      Escape: () => (branch !== null ? close() : act({ type: "past", on: false })),
    };
    const run = Object.hasOwn(actions, e.key) ? actions[e.key] : undefined;
    if (run === undefined) return;
    e.preventDefault();
    run();
  };

  const past = useMemo(
    () => (session.past ? causalPast(shown, [cursor]) : null),
    [session.past, shown, cursor],
  );
  const added = useMemo(
    () => new Set((branch?.edits ?? []).flatMap((e) => (e.kind === "add-fault" ? e.fault.id : []))),
    [branch],
  );
  const sentence = sentenceOf(shown, event);

  return (
    <section
      class="debugger"
      ref={root}
      onKeyDown={onKeyDown}
      aria-label="Debugger"
      data-hash={shown.hash}
      data-events={shown.events.length}
      data-cursor={cursor}
      data-side={active}
    >
      <div class="stock" key="stock">
        {branch === null ? (
          <Verdict trace={shown} onFind={() => act({ type: "goto", event: last, past: true })} />
        ) : (
          <div class="compare-head" key="compare-head">
            <h2>What if: {branch.edits.map((e) => describeEdit(e, trace)).join("; ")}</h2>
            <p>
              {branch.divergence === null
                ? "It made no difference: both runs are the same, event for event."
                : `The runs part at ${formatTime(partingTime(session, branch.divergence))}. A broken line marks the place.`}
            </p>
            <button type="button" class="close-branch" onClick={close}>
              Close what-if
            </button>
          </div>
        )}

        {/* biome-ignore lint/a11y/useSemanticElements: a field set is for forms */}
        <div
          key="diagrams"
          class="diagrams"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys move through events here
          tabIndex={0}
          role="group"
          aria-label="Space-time diagram. Arrow keys move through events, question mark lists all keys. The event list below says the same in words."
        >
          {(branch === null ? (["original"] as const) : (["original", "branch"] as const)).map(
            (side) => (
              <div key={side} class="pane" data-active={active === side}>
                {branch !== null && (
                  <PaneHead
                    title={side === "original" ? "As it happened" : "What if"}
                    trace={recordingOf(session, side).trace}
                    active={active === side}
                    onActivate={() => act({ type: "activate", side })}
                  />
                )}
                <Diagram session={session} side={side} dispatch={act} compact={branch !== null} />
              </div>
            ),
          )}
        </div>
        <Overview session={session} dispatch={act} />

        <div class="transport">
          <div class="buttons">
            <IconButton label="First event" onClick={() => goto(0)} path="M5 4v12M16 4l-8 6 8 6z" />
            <IconButton
              label="Previous event"
              onClick={() => goto(cursor - 1)}
              path="M14 4l-8 6 8 6z"
            />
            <IconButton
              label={playing ? "Pause" : "Play"}
              onClick={togglePlay}
              path={playing ? "M7 4v12M13 4v12" : "M6 3l11 7-11 7z"}
            />
            <IconButton label="Next event" onClick={() => goto(cursor + 1)} path="M6 4l8 6-8 6z" />
            <IconButton
              label="Last event"
              onClick={() => goto(last)}
              path="M15 4v12M4 4l8 6-8 6z"
            />
          </div>
          <input
            type="range"
            class="scrub"
            min="0"
            max={last}
            step="1"
            value={cursor}
            aria-label="Event"
            aria-valuetext={`${cursor + 1} of ${last + 1}, ${formatTime(event.t)}: ${sentence}`}
            onInput={(e) => act({ type: "goto", event: e.currentTarget.valueAsNumber })}
          />
          <div class="buttons">
            <IconButton label="Zoom out" onClick={() => zoom(1 / 1.6)} path="M4 10h12" />
            <IconButton label="Zoom in" onClick={() => zoom(1.6)} path="M4 10h12M10 4v12" />
            <IconButton
              label="Show the whole run"
              onClick={() => act({ type: "fit" })}
              path="M3 5v10M17 5v10M5 10h10M8 7l-3 3 3 3M12 7l3 3-3 3"
            />
          </div>
        </div>

        <div class="reading">
          <p class="now" data-trouble={isTrouble(event)}>
            <span class="figure">{formatTime(event.t)}</span> <span>{sentence}</span>
          </p>
          <p class="sr" aria-live={playing ? "off" : "polite"}>
            {playing ? "" : `${formatTime(event.t)}: ${sentence}`}
          </p>
          <div class="options">
            <label>
              <input
                type="checkbox"
                checked={session.past}
                onChange={(e) => act({ type: "past", on: e.currentTarget.checked })}
              />{" "}
              Only what led here
            </label>
            <label>
              <input
                type="checkbox"
                checked={mode === "true"}
                onChange={(e) =>
                  act({ type: "mode", mode: e.currentTarget.checked ? "true" : "even" })
                }
              />{" "}
              Time to scale
            </label>
            <button type="button" class="link" onClick={() => setKeysShown(true)}>
              Keys and signs
            </button>
          </div>
        </div>
      </div>

      {problem !== null && (
        <p class="problem" role="alert">
          The what-if could not be run. {problem}
        </p>
      )}

      <div class="inspector" data-story={shown.violation !== null}>
        {shown.violation !== null && <Story trace={shown} cursor={cursor} onGoto={goto} />}
        <Nodes index={index} cursor={cursor} />
        <div class="column">
          {rerun === null ? (
            <section class="what-if" aria-label="What if">
              <h3>What if</h3>
              <p class="note">{noRerun ?? "Not available here."}</p>
            </section>
          ) : (
            <WhatIf index={index} cursor={cursor} busy={busy} onEdit={edit} />
          )}
          <PlanView trace={shown} added={added} busy={busy} onEdit={rerun === null ? null : edit} />
        </div>
      </div>
      <div class="inspector lists">
        <EventList trace={shown} cursor={cursor} past={past} onGoto={goto} />
        <History index={index} cursor={cursor} onGoto={goto} />
      </div>
      <p class="colophon">
        {shown.events.length} events, trace hash <code>{shown.hash}</code>. The same plan gives the
        same hash on any machine.
      </p>
      {keysShown && <KeyMap onClose={() => setKeysShown(false)} />}
    </section>
  );
}

function partingTime(session: Session, divergence: number): number {
  const { original, branch } = session;
  const at = (trace: Trace) => trace.events[divergence]?.t ?? Number.POSITIVE_INFINITY;
  return Math.min(at(original.trace), at(branch!.recording.trace));
}

/** How a run ended, first of all. */
function Verdict({ trace, onFind }: { trace: Trace; onFind: () => void }) {
  const { violation } = trace;
  if (violation === null) {
    return (
      <div class="verdict" data-broken="false">
        <h2>No check failed in this run</h2>
        <p>
          {trace.stats.linearizability === "unknown"
            ? "Except that the client history was too hard to judge, so this is not a pass."
            : `Every check held for ${formatTime(trace.stats.time)}. Other runs may differ.`}{" "}
          {unanswered(trace)}
        </p>
      </div>
    );
  }
  return (
    <div class="verdict" data-broken="true">
      <h2>
        Broken after <span class="figure">{formatTime(violation.t)}</span>
      </h2>
      <p>
        {violation.message}.{" "}
        <button type="button" class="link" onClick={onFind}>
          Show what led to it
        </button>
      </p>
      <p class="note">
        Failed check: {violation.name}
        {violation.kind === "eventually" && " (at the end)"}
      </p>
    </div>
  );
}

function PaneHead({
  title,
  trace,
  active,
  onActivate,
}: {
  title: string;
  trace: Trace;
  active: boolean;
  onActivate: () => void;
}) {
  const { violation } = trace;
  return (
    <p class="pane-head" data-broken={violation !== null}>
      <button type="button" class="link" aria-pressed={active} onClick={onActivate}>
        {title}
      </button>{" "}
      <span>
        {violation === null
          ? noCheckFailed(trace)
          : `broken after ${formatTime(violation.t)}: ${violation.message}`}
      </span>
    </p>
  );
}

function IconButton({
  label,
  path,
  onClick,
}: {
  label: string;
  path: string;
  onClick: () => void;
}) {
  return (
    <button type="button" class="icon" aria-label={label} title={label} onClick={onClick}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d={path} />
      </svg>
    </button>
  );
}
