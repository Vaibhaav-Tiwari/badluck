import { useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { paintOverview, prepare } from "../draw/paint.ts";
import { AXIS, buildScene } from "../model/scene.ts";
import { type Action, recordingOf, type Session, widthOf } from "../model/session.ts";
import { usePalette, useWidth } from "./hooks.ts";

/** The whole run in miniature, with a window over the part that is shown above. */
export function Overview({
  session,
  dispatch,
}: {
  session: Session;
  dispatch: (action: Action) => void;
}) {
  const { index, scales } = recordingOf(session);
  const { mode, view } = session;
  const total = widthOf(session);
  const [ref, width] = useWidth();
  const canvas = useRef<HTMLCanvasElement>(null);
  const palette = usePalette(canvas);
  const laneHeight = 8;
  const scene = useMemo(() => {
    const all = { from: 0, span: total };
    return buildScene(index, scales[mode], {
      width: Math.max(1, width),
      laneHeight,
      view: all,
      past: null,
    });
  }, [index, scales, mode, width, total]);
  const height = scene.height - AXIS;

  useLayoutEffect(() => {
    const ctx = prepare(canvas.current!, width, height);
    if (ctx !== null) paintOverview(ctx, scene, palette);
  }, [scene, palette, width]);

  const centre = (e: PointerEvent) => {
    const box = ref.current!.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * total;
    dispatch({ type: "view", view: { ...view, from: x - view.span / 2 } });
  };
  const cursor = scene.xOf(session.cursor[session.active]);
  return (
    <div class="overview">
      <div
        class="plot"
        ref={ref}
        style={{ height: `${height}px` }}
        aria-hidden="true"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          centre(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) centre(e);
        }}
      >
        <canvas ref={canvas} />
        <div class="overview-cursor" style={{ left: `${cursor}px` }} />
        <div
          class="overview-window"
          style={{
            left: `${(view.from / total) * 100}%`,
            width: `${(view.span / total) * 100}%`,
          }}
        />
      </div>
    </div>
  );
}
