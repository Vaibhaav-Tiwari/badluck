import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { type Palette, readPalette } from "../draw/palette.ts";

/** Width of an element, following every change. 0 until it is known. */
export function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current!;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
export const prefersReducedMotion = () => reduced.matches;

// ---------------------------------------------------------------------------------------------
// Theme

export type Theme = "system" | "light" | "dark";
const KEY = "badluck-theme";
const changed = new EventTarget();

export function storedTheme(): Theme {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system"; // Storage can be switched off.
  }
}

export function setTheme(theme: Theme): void {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Then it lasts until the page is closed.
  }
  changed.dispatchEvent(new Event("change"));
}

/** The canvas cannot use the style sheet's colours by itself. */
export function usePalette(canvas: RefObject<Element | null>): Palette {
  const [palette, setPalette] = useState(() => readPalette());
  useLayoutEffect(() => {
    const update = () => setPalette(readPalette(canvas.current ?? undefined));
    update();
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", update);
    changed.addEventListener("change", update);
    // Text drawn before the fonts have arrived would keep its fallback.
    document.fonts.ready.then(update);
    return () => {
      dark.removeEventListener("change", update);
      changed.removeEventListener("change", update);
    };
  }, [canvas]);
  return palette;
}
