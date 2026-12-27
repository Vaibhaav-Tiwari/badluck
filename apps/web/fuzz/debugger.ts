// Properties of the debugger, whatever one does to it. Run with `pnpm fuzz`, which starts a server
// and writes `expected.ts`: what the engine in Node says about the run that the page shows.
import { always, eventually, now } from "@antithesishq/bombadil";
import { actions, extract, getFingerprint } from "@antithesishq/bombadil/browser";
import { expected, hash } from "./expected.ts";

export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults";

const view = extract(({ document }) => {
  const root = document.querySelector<HTMLElement>(".debugger");
  if (root === null) return null;
  const text = (selector: string) =>
    [...root.querySelectorAll(selector)].map((e) => e.textContent ?? "");
  return {
    hash: root.dataset.hash ?? "",
    cursor: Number(root.dataset.cursor),
    events: Number(root.dataset.events),
    slider: Number(root.querySelector<HTMLInputElement>(".scrub")?.value),
    sentence: text(".now > span:last-child").join(""),
    selected: text('[role="option"][aria-selected="true"]'),
    past: root.querySelector<HTMLInputElement>(".options input")?.checked ?? false,
    status: text(".node .status"),
    values: text(".node .state .row:not([data-change='removed']) .value"),
    durable: text(".node .durable code"),
    buffered: text(".node .buffered code"),
  };
});

/** Remembers, in the page, what was there before a what-if, and compares when it is closed. */
const restored = extract(({ document, window }) => {
  const memory = window as unknown as { before?: string; inBranch?: boolean; wrong?: string };
  const root = document.querySelector<HTMLElement>(".debugger");
  if (root === null) return null;
  const current = JSON.stringify([
    root.dataset.hash,
    root.dataset.cursor,
    [...root.querySelectorAll<HTMLInputElement>(".options input")].map((e) => e.checked),
    root.querySelector(".inspector")?.textContent,
    root.querySelector<HTMLElement>(".overview-window")?.style.cssText,
  ]);
  const inBranch = root.querySelectorAll(".pane").length === 2;
  if (!inBranch) {
    if (memory.inBranch && memory.before !== undefined && memory.before !== current) {
      memory.wrong = `before: ${memory.before}\nafter: ${current}`;
    }
    memory.before = current;
  }
  memory.inBranch = inBranch;
  return { inBranch, wrong: memory.wrong ?? null };
});

/** Without this, a run in which nothing ever opened would pass all the rest. */
export const theDebuggerOpens = eventually(() => view.current !== null).within(10, "seconds");

export const cursorStaysInsideTheTrace = always(() => {
  const v = view.current;
  if (v === null) return true;
  return (
    Number.isInteger(v.cursor) && v.cursor >= 0 && v.cursor < v.events && v.slider === v.cursor
  );
});

export const listAndDiagramAgree = always(() => {
  const v = view.current;
  if (v === null) return true;
  // With only the past shown, the event at the cursor is always part of it.
  return v.selected.length === 1 && v.selected[0]!.endsWith(v.sentence.replace(/^World /, ""));
});

/** Which values share a line is the page's choice. */
const leaves = (value: unknown): string[] =>
  typeof value === "object" && value !== null && Object.keys(value).length > 0
    ? Object.values(value).flatMap(leaves)
    : [JSON.stringify(value)];

export const inspectorShowsWhatReplayGives = always(() => {
  const v = view.current;
  if (v === null || v.hash !== hash) return true;
  const e = expected[v.cursor]!;
  const values = v.values.flatMap((text) => leaves(JSON.parse(text)));
  const shown = [v.status, values, v.durable, v.buffered];
  return JSON.stringify(shown) === JSON.stringify([e.status, e.values, e.durable, e.buffered]);
});

export const closingAWhatIfRestoresTheOriginal = always(
  now(() => restored.current === null || restored.current.wrong === null),
);

const keys = { left: 37, up: 38, right: 39, down: 40, home: 36, end: 35, escape: 27 };

const buttons = extract(({ document, window }) =>
  [
    ...document.querySelectorAll(
      ".debugger button:not(:disabled):not([aria-label='Play']):not([aria-label='Pause']), .debugger input[type=checkbox], .diagram .touch, dialog button",
    ),
  ].flatMap((element) => {
    const box = element.getBoundingClientRect();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const top = document.elementFromPoint(point.x, point.y);
    const visible = point.y > 0 && point.y < window.innerHeight && element.contains(top);
    const edits = element.closest("[data-edit], .compare-head") !== null;
    return visible ? [{ fingerprint: getFingerprint(element), box: box.toJSON(), edits }] : [];
  }),
);

export const useTheDebugger = actions(() => [
  ...Object.values(keys).map((code) => ({ PressKey: { code } })),
  // The first ones open and close what-ifs, which chance alone would rarely get to.
  ...[...buttons.current.filter(({ edits }) => edits), ...buttons.current].map(
    ({ fingerprint, box }) => ({
      Click: {
        fingerprint,
        point: {
          x: [Math.max(1, Math.ceil(box.x + 1)), Math.floor(box.x + box.width - 1)] as [
            number,
            number,
          ],
          y: [Math.max(1, Math.ceil(box.y + 1)), Math.floor(box.y + box.height - 1)] as [
            number,
            number,
          ],
        },
      },
    }),
  ),
  { ScrollDown: { origin: { x: 60, y: 400 }, distance: 300 } },
  { ScrollUp: { origin: { x: 60, y: 400 }, distance: 300 } },
]);
