import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { paintCursor, paintScene, paintSplit, prepare } from "../draw/paint.ts";
import { causalPast } from "../model/causality.ts";
import { formatTime, sentenceOf } from "../model/describe.ts";
import { AXIS, buildScene, hitTest } from "../model/scene.ts";
import { type Action, recordingOf, type Session, type Side, widthOf } from "../model/session.ts";
import { zoomView } from "../model/view.ts";
import { usePalette, useWidth } from "./hooks.ts";

/** Below this the pointer has not moved, as far as anybody can tell. */
const SLOP = 4;

/** Few lanes get more room each, so that the diagram is never a thin strip. */
const roomy = (lanes: number, narrow: boolean) =>
  Math.max(narrow ? 46 : 50, Math.min(narrow ? 84 : 120, (narrow ? 230 : 300) / lanes));

interface Props {
  session: Session;
  side: Side;
  dispatch: (action: Action) => void;
  compact: boolean;
}

/** The space-time diagram: a lane per client and node, time to the right. */
export function Diagram({ session, side, dispatch, compact }: Props) {
  const recording = recordingOf(session, side);
  const { trace, index } = recording;
  const { mode, view, past: pastOnly } = session;
  const active = session.active === side;
  const cursor = session.cursor[side];
  const scale = recording.scales[mode];
  const [ref, width] = useWidth();
  const base = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const palette = usePalette(base);
  const [hover, setHover] = useState<{ event: number; x: number; y: number } | null>(null);

  const narrow = width < 560;
  const laneHeight = compact ? (narrow ? 34 : 42) : roomy(index.lanes.length, narrow);
  const lit = active && pastOnly ? cursor : null;
  const past = useMemo(() => (lit === null ? null : causalPast(trace, [lit])), [trace, lit]);
  const scene = useMemo(
    () => buildScene(index, scale, { width: Math.max(1, width), laneHeight, view, past }),
    [index, scale, width, laneHeight, view, past],
  );

  useLayoutEffect(() => {
    const ctx = prepare(base.current!, width, scene.height);
    if (ctx === null) return;
    paintScene(ctx, scene, palette);
    const { branch } = session;
    if (branch !== null && branch.divergence !== null) {
      paintSplit(ctx, scene, branch.divergence, palette);
    }
  }, [scene, palette, width, session.branch]);

  const event = trace.events[cursor]!;
  useLayoutEffect(() => {
    const ctx = prepare(overlay.current!, width, scene.height);
    if (ctx === null) return;
    const y = event.node === null ? null : scene.lanes[index.laneIndex.get(event.node)!]!.y;
    // What comes after the cursor is veiled, except when two outcomes are being compared.
    const veil = session.branch === null && cursor < trace.events.length - 1;
    paintCursor(ctx, scene, cursor, y, formatTime(event.t), palette, veil);
  }, [scene, palette, width, cursor, session.branch]);

  // The handlers below live longer than one rendering.
  const now = useRef({ session, scene, scale, width });
  now.current = { session, scene, scale, width };

  useEffect(() => {
    const element = overlay.current!;
    const pointers = new Map<number, { x: number; y: number }>();
    let start: { x: number; y: number; from: number; scrub: boolean } | null = null;
    let moved = false;

    const place = (e: PointerEvent | WheelEvent) => {
      const box = element.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const eventAt = (x: number) => {
      const { session, scale, width } = now.current;
      return scale.eventAt(session.view.from + (x / width) * session.view.span);
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const at = place(e);
      pointers.set(e.pointerId, at);
      element.setPointerCapture(e.pointerId);
      const { scene, session } = now.current;
      const onCursor = Math.abs(scene.xOf(session.cursor[side]) - at.x) < 7;
      start = { ...at, from: session.view.from, scrub: at.y < AXIS || onCursor };
      moved = false;
      setHover(null);
    };
    const move = (e: PointerEvent) => {
      const at = place(e);
      const { scene, session, width } = now.current;
      const before = pointers.get(e.pointerId);
      if (before === undefined) {
        const event = e.pointerType === "mouse" ? hitTest(scene, index, at.x, at.y) : null;
        setHover(event === null ? null : { event, ...at });
        return;
      }
      if (pointers.size === 2) {
        const [other] = [...pointers].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
        const factor = Math.abs(at.x - other!.x) / Math.max(20, Math.abs(before.x - other!.x));
        const anchor = (at.x + other!.x) / 2 / width;
        const view = zoomView(session.view, Math.max(0.5, factor), anchor, widthOf(session));
        dispatch({ type: "view", view });
        moved = true;
      } else if (start !== null) {
        moved ||= Math.hypot(at.x - start.x, at.y - start.y) > SLOP;
        if (moved && start.scrub) {
          dispatch({ type: "goto", event: eventAt(at.x), side, past: false });
        } else if (moved) {
          const from = start.from - ((at.x - start.x) / width) * session.view.span;
          dispatch({ type: "view", view: { ...session.view, from } });
        }
      }
      pointers.set(e.pointerId, at);
    };
    const up = (e: PointerEvent) => {
      const known = pointers.delete(e.pointerId);
      if (!known || pointers.size > 0) {
        start = null;
        return;
      }
      if (!moved && start !== null && e.type === "pointerup") {
        const at = place(e);
        const reach = e.pointerType === "mouse" ? 10 : 20;
        const hit = at.y < AXIS ? null : hitTest(now.current.scene, index, at.x, at.y, reach);
        const event = hit ?? eventAt(at.x);
        dispatch({ type: "goto", event, side, past: hit !== null });
      }
      start = null;
    };
    const wheel = (e: WheelEvent) => {
      const { session, width } = now.current;
      const { view } = session;
      const sideways = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.01);
        const anchor = place(e).x / width;
        dispatch({ type: "view", view: zoomView(view, factor, anchor, widthOf(session)) });
      } else if (Math.abs(sideways) > Math.abs(e.shiftKey ? 0 : e.deltaY)) {
        const from = view.from + (sideways / width) * view.span;
        dispatch({ type: "view", view: { ...view, from } });
      } else {
        return; // Leave scrolling the page to the page.
      }
      e.preventDefault();
    };
    const leave = () => setHover(null);
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", up);
    element.addEventListener("pointerleave", leave);
    element.addEventListener("wheel", wheel, { passive: false });
    return () => {
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", up);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("wheel", wheel);
    };
  }, [index, side, dispatch]);

  const hovered = hover === null ? null : trace.events[hover.event];
  return (
    <div class="diagram" data-active={active} data-side={side}>
      <ol class="lane-names" aria-hidden="true" style={{ height: `${scene.height}px` }}>
        {scene.lanes.map((lane) => (
          <li
            key={lane.id}
            style={{ top: `${lane.y}px` }}
            data-kind={lane.kind}
            data-current={lane.id === event.node}
            title={lane.id}
          >
            {lane.id}
          </li>
        ))}
      </ol>
      <div class="plot" ref={ref} aria-hidden="true" style={{ height: `${scene.height}px` }}>
        <canvas ref={base} />
        <canvas ref={overlay} class="touch" />
        {hovered && hover && (
          <p
            class="hover"
            style={{
              left: `${Math.max(0, Math.min(width - 280, hover.x + 14))}px`,
              top: `${hover.y + 16}px`,
            }}
          >
            {formatTime(hovered.t)}: {sentenceOf(trace, hovered)}
          </p>
        )}
      </div>
    </div>
  );
}
