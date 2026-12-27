import type { Trace } from "badluck";
import { useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { paintOverview, prepare } from "../draw/paint.ts";
import { makeScale } from "../model/scale.ts";
import { buildScene } from "../model/scene.ts";
import { indexTrace } from "../model/trace-index.ts";
import { usePalette, useWidth } from "./hooks.ts";

const HEIGHT = 120;

/** A real run, too small to read but large enough to recognise. */
export function Thumbnail({ trace }: { trace: Trace | null }) {
  const [box, width] = useWidth();
  const canvas = useRef<HTMLCanvasElement>(null);
  const palette = usePalette(canvas);
  const scene = useMemo(() => {
    if (trace === null || width === 0) return null;
    const index = indexTrace(trace);
    const scale = makeScale(trace, "even");
    return buildScene(index, scale, {
      width,
      laneHeight: HEIGHT / index.lanes.length,
      view: { from: 0, span: scale.width },
      past: null,
    });
  }, [trace, width]);
  useLayoutEffect(() => {
    if (scene === null) return;
    const ctx = prepare(canvas.current!, width, HEIGHT);
    if (ctx !== null) paintOverview(ctx, scene, palette, true);
  }, [scene, palette, width]);
  return (
    <div ref={box} class="thumbnail" style={{ height: `${HEIGHT}px` }}>
      <canvas ref={canvas} />
    </div>
  );
}
