import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { paintGlyph, prepare } from "../draw/paint.ts";
import type { GlyphShape } from "../model/scene.ts";
import { usePalette } from "./hooks.ts";

const KEYS: [keys: string[], meaning: string][] = [
  [["←", "→"], "Previous, next event"],
  [["Shift ←", "Shift →"], "The same, in this lane only"],
  [["↑", "↓"], "Lane above, below"],
  [["Page Up", "Page Down"], "Ten events at a time"],
  [["Home", "End"], "First, last event"],
  [["Space"], "Play or pause"],
  [["C"], "Go to what caused this"],
  [["P"], "Show only what led here"],
  [["T"], "Time to scale, or evened out"],
  [["+", "−", "0"], "Zoom in, out, show the whole run"],
  [["L", "D", "W"], "What if this message was lost, delayed, delivered twice"],
  [["X", "F"], "What if this node crashed, froze"],
  [["O"], "Switch between the original and the what-if"],
  [["Esc"], "Close the what-if"],
  [["?"], "This list"],
];

const SIGNS: [shape: GlyphShape, trouble: boolean, meaning: string][] = [
  ["start", false, "Node starts"],
  ["crash", true, "Node crashes; hatching until it is back"],
  ["pause", true, "Node freezes; fine ticks until it wakes"],
  ["clock", true, "Clock jumps"],
  ["lost", true, "Message lost"],
  ["observe", false, "Node publishes new state"],
  ["disk", false, "Disk operation, not yet safe"],
  ["sync", false, "Data is on the disk"],
  ["deliver", false, "Message sent or received"],
  ["tick", false, "Anything else, such as a timer"],
];

export function KeyMap({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // By default that is the button at the end, and small screens would scroll there.
    title.current!.focus();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      class="key-map"
      aria-labelledby="keys-title"
      onClose={onClose}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
    >
      <div>
        <h2 id="keys-title" ref={title} tabIndex={-1}>
          Keys and signs
        </h2>
        <p>Keys work while the focus is inside the debugger.</p>
        <dl class="keys">
          {KEYS.map(([keys, meaning]) => (
            <div key={meaning}>
              <dt>
                {keys.map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </dt>
              <dd>{meaning}</dd>
            </div>
          ))}
        </dl>
        <h3>Signs in the diagram</h3>
        <dl class="signs">
          {SIGNS.map(([shape, trouble, meaning]) => (
            <div key={meaning}>
              <dt>
                <Sign shape={shape} trouble={trouble} />
              </dt>
              <dd>{meaning}</dd>
            </div>
          ))}
        </dl>
        <p>
          Slanted lines are messages. Above a client's lane, each bracket is one request, dashed if
          the client never learned how it ended. A ragged line between lanes is a cut in the
          network. Time runs to the right and is evened out unless you ask for it to scale.
        </p>
        <button type="button" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
    </dialog>
  );
}

function Sign({ shape, trouble }: { shape: GlyphShape; trouble: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const palette = usePalette(canvas);
  useLayoutEffect(() => {
    const ctx = prepare(canvas.current!, 24, 22);
    if (ctx === null) return;
    paintGlyph(ctx, { shape, trouble, event: 0, x: 12, y: 11, count: 1, lit: true }, palette);
  }, [palette, shape, trouble]);
  return <canvas ref={canvas} style={{ width: "24px", height: "22px" }} />;
}
