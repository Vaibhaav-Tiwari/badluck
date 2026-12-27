/** Colours of the current theme, for drawing on canvas. The values live in the style sheet. */
export interface Palette {
  paper: string;
  ink: string;
  soft: string;
  rule: string;
  alarm: string;
  font: string;
}

export function readPalette(): Palette {
  const style = getComputedStyle(document.documentElement);
  const get = (name: string) => style.getPropertyValue(name).trim();
  return {
    paper: get("--paper"),
    ink: get("--ink"),
    soft: get("--soft"),
    rule: get("--rule"),
    alarm: get("--alarm"),
    font: get("--sans"),
  };
}
