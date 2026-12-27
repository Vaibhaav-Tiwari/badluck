import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { unifiedMergeView } from "@codemirror/merge";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";

/** Weight and slant instead of colours: the only colour on this site means trouble. */
const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword], fontWeight: "700" },
  { tag: [tags.comment], fontStyle: "italic", color: "var(--soft)" },
  { tag: [tags.string, tags.regexp], color: "var(--soft)", fontWeight: "500" },
  { tag: [tags.typeName], color: "var(--soft)" },
]);

const theme = EditorView.theme({
  "&": { backgroundColor: "transparent", color: "var(--ink)", fontSize: "0.875rem" },
  ".cm-content": { fontFamily: "var(--mono)", caretColor: "var(--ink)", padding: "12px 0" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--soft)",
    border: "none",
    fontFamily: "var(--mono)",
  },
  ".cm-cursor": { borderLeftColor: "var(--ink)", borderLeftWidth: "2px" },
  "&.cm-focused": { outline: "2px solid var(--ink)", outlineOffset: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
    backgroundColor: "var(--select) !important",
  },
  ".cm-changedLine, .cm-insertedLine": { backgroundColor: "var(--wash) !important" },
  ".cm-changedText": { background: "none !important", textDecoration: "underline 1.5px" },
  ".cm-deletedChunk": { backgroundColor: "transparent !important" },
  ".cm-deletedChunk .cm-deletedLine, .cm-deletedLine del, .cm-deletedText": {
    background: "none !important",
    textDecoration: "line-through",
    color: "var(--soft)",
  },
  ".cm-collapsedLines": {
    background: "none",
    color: "var(--soft)",
    borderBlock: "1px solid var(--rule)",
    padding: "4px 8px",
    fontFamily: "var(--sans)",
  },
  ".cm-changeGutter .cm-changedLineGutter": { background: "var(--ink)" },
  ".cm-changeGutter .cm-deletedLineGutter": { background: "var(--soft)" },
});

/** The editor measures characters once, so the font has to be there first. */
export const fontReady = document.fonts.load('14px "Spline Sans Mono"').catch(() => []);

interface Options {
  value: string;
  against: string | null;
  label: string;
  onChange: ((value: string) => void) | null;
}

export function createEditor(parent: HTMLElement, options: Options) {
  const comparison = new Compartment();
  const compared = (against: string | null) =>
    against === null
      ? []
      : unifiedMergeView({
          original: against,
          mergeControls: false,
          syntaxHighlightDeletions: false,
          // Someone who only reads came for the difference.
          ...(options.onChange === null && { collapseUnchanged: { margin: 6, minSize: 8 } }),
        });
  const { onChange } = options;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.value,
      extensions: [
        lineNumbers(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        javascript({ typescript: true }),
        syntaxHighlighting(highlight),
        // Tab is left alone, so that the keyboard can get out again.
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ "aria-label": options.label, tabindex: "0" }),
        theme,
        comparison.of(compared(options.against)),
        onChange === null
          ? [EditorState.readOnly.of(true)]
          : EditorView.updateListener.of((update) => {
              if (update.docChanged) onChange(update.state.doc.toString());
            }),
      ],
    }),
  });
  let against = options.against;
  return {
    compare(text: string | null) {
      if (text === against) return;
      against = text;
      view.dispatch({ effects: comparison.reconfigure(compared(text)) });
    },
    destroy: () => view.destroy(),
  };
}
