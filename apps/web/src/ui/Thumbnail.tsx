import type { Trace } from "badluck";
import { useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { paintOverview, prepare } from "../draw/paint.ts";
import { makeScale } from "../model/scale.ts";
import { AXIS, buildScene } from "../model/scene.ts";
import { indexTrace } from "../model/trace-index.ts";
import { usePalette } from "./hooks.ts";

const WIDTH = 220;

/** A real run, too small to read but large enough to recognise. */
export function Thumbnail({ trace }: { trace: Trace | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const palette = usePalette();
  const scene = useMemo(() => {
    if (trace === null) return null;
    const index = indexTrace(trace);
    const scale = makeScale(trace, "even");
    return buildScene(index, scale, {
      width: WIDTH,
      laneHeight: Math.min(26, 84 / index.lanes.length),
      view: { from: 0, span: scale.width },
      past: null,
    });
  }, [trace]);
  const height = scene === null ? 84 : scene.height - AXIS;
  useLayoutEffect(() => {
    if (scene === null) return;
    const ctx = prepare(canvas.current!, WIDTH, height);
    if (ctx !== null) paintOverview(ctx, scene, palette);
  }, [scene, palette]);
  return (
    <canvas
      ref={canvas}
      class="thumbnail"
      aria-hidden="true"
      style={{ width: `${WIDTH}px`, height: `${height}px` }}
    />
  );
}
