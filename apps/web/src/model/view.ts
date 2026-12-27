/** The visible part of a scale, in its units. */
export interface View {
  from: number;
  span: number;
}

/** Zooming in stops when this many units fill the view. */
export const MIN_SPAN = 6;

export function clampView(view: View, width: number): View {
  const span = Math.max(Math.min(MIN_SPAN, width), Math.min(width, view.span));
  return { span, from: Math.max(0, Math.min(width - span, view.from)) };
}

/** Zooms by `factor`, keeping what is at `anchor` (0 = left edge, 1 = right edge) in place. */
export function zoomView(view: View, factor: number, anchor: number, width: number): View {
  const { span } = clampView({ from: 0, span: view.span / factor }, width);
  return clampView({ span, from: view.from + (view.span - span) * anchor }, width);
}

/** Moves the view just enough to keep a position comfortably inside. */
export function reveal(view: View, x: number, width: number): View {
  const margin = view.span * 0.08;
  if (x < view.from + margin) return clampView({ ...view, from: x - margin }, width);
  if (x > view.from + view.span - margin) {
    return clampView({ ...view, from: x - view.span + margin }, width);
  }
  return view;
}
