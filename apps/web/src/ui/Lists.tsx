import type { Trace } from "badluck";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Past } from "../model/causality.ts";
import { brief, describeEvent, formatTime, isTrouble, sentenceOf } from "../model/describe.ts";
import { lastAtMost, type TraceIndex } from "../model/trace-index.ts";

const ROW = 28;
const EXTRA = 8;

interface EventListProps {
  trace: Trace;
  cursor: number;
  past: Past | null;
  onGoto: (event: number) => void;
}

/** The diagram in words. Only the rows in sight exist, so length does not matter. */
export function EventList({ trace, cursor, past, onGoto }: EventListProps) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const ids = useMemo(
    () => trace.events.filter((e) => past === null || past.has(e.id)).map((e) => e.id),
    [trace, past],
  );
  const position = Math.max(0, lastAtMost(ids, cursor));
  const height = 336;

  // Keep the current row in sight without ever scrolling the page itself.
  useLayoutEffect(() => {
    const element = box.current!;
    const y = position * ROW;
    if (y < element.scrollTop) element.scrollTop = y;
    else if (y + ROW > element.scrollTop + element.clientHeight) {
      element.scrollTop = y + ROW - element.clientHeight;
    }
    setTop(element.scrollTop);
  }, [position, ids]);

  const first = Math.max(0, Math.floor(top / ROW) - EXTRA);
  const last = Math.min(ids.length, Math.ceil((top + height) / ROW) + EXTRA);
  const rows = ids.slice(first, last);
  if (position < first || position >= last) rows.push(ids[position]!);

  return (
    <section class="events">
      <h3 id="events-title">{past === null ? "Every event" : "What led here"}</h3>
      <div
        class="event-list"
        ref={box}
        role="listbox"
        tabIndex={0}
        aria-labelledby="events-title"
        aria-activedescendant={`event-${ids[position]}`}
        style={{ maxHeight: `${height}px` }}
        onScroll={(e) => setTop(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          const by = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
          if (by === undefined || e.shiftKey) return;
          e.preventDefault();
          e.stopPropagation();
          onGoto(ids[Math.max(0, Math.min(ids.length - 1, position + by))]!);
        }}
      >
        <div style={{ height: `${ids.length * ROW}px` }} role="presentation" class="event-rows">
          {rows.map((id) => {
            const event = trace.events[id]!;
            const at = lastAtMost(ids, id);
            return (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the list box handles the keyboard
              // biome-ignore lint/a11y/useFocusableInteractive: focus stays on the list box
              <div
                key={id}
                id={`event-${id}`}
                role="option"
                aria-selected={id === cursor}
                aria-posinset={at + 1}
                aria-setsize={ids.length}
                data-trouble={isTrouble(event)}
                data-later={id > cursor}
                style={{ top: `${at * ROW}px`, height: `${ROW}px` }}
                onClick={() => onGoto(id)}
              >
                <span class="figure">{formatTime(event.t)}</span>{" "}
                {event.node === null ? (
                  <span>{sentenceOf(trace, event)}</span>
                ) : (
                  <>
                    <b>{event.node}</b> <span>{describeEvent(trace, event)}</span>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

const MOST_OPERATIONS = 100;

/** What the clients saw: the history that the checks judge. */
export function History({
  index,
  cursor,
  onGoto,
}: {
  index: TraceIndex;
  cursor: number;
  onGoto: (event: number) => void;
}) {
  const { operations, trace } = index;
  const length = trace.stats.time || 1;
  const now = trace.events[cursor]!.t;
  return (
    <section class="history">
      <h3>What the clients saw</h3>
      {operations.length === 0 ? (
        <p class="note">No client asked for anything.</p>
      ) : (
        // biome-ignore lint/a11y/useSemanticElements: a field set is for forms
        // biome-ignore lint/a11y/noNoninteractiveTabindex: scrolls, so the keyboard must reach it
        <div class="scroll" tabIndex={0} role="group" aria-label="Client operations">
          <table>
            <thead>
              <tr>
                <th scope="col">Operation</th>
                <th scope="col">Asked</th>
                <th scope="col">Told</th>
                <th scope="col" class="when">
                  When
                </th>
              </tr>
            </thead>
            <tbody>
              {operations.slice(0, MOST_OPERATIONS).map((op) => {
                const started = op.invoke <= cursor;
                const known = op.end !== null && op.end <= cursor;
                const from = (op.t0 / length) * 100;
                const to = op.t1 === null ? 100 : (op.t1 / length) * 100;
                return (
                  <tr key={op.op} data-later={!started}>
                    <th scope="row">
                      <button type="button" class="link" onClick={() => onGoto(op.invoke)}>
                        {op.client} {op.op}
                      </button>
                    </th>
                    <td>
                      <code>{brief(op.input, 32)}</code>
                    </td>
                    <td>
                      {!known ? (
                        <span class="note">{started ? "waiting" : "not started"}</span>
                      ) : op.status === "ok" ? (
                        <code>{brief(op.result, 32)}</code>
                      ) : (
                        <span>nothing certain: {brief(op.result, 40).replaceAll('"', "")}</span>
                      )}
                    </td>
                    <td class="when">
                      <span class="interval" data-status={op.status}>
                        <i style={{ left: `${from}%`, width: `${Math.max(1, to - from)}%` }} />
                        <u style={{ left: `${(now / length) * 100}%` }} />
                      </span>
                      <small>
                        {formatTime(op.t0)} to {op.t1 === null ? "open" : formatTime(op.t1)}
                      </small>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {operations.length > MOST_OPERATIONS && (
            <p class="note">{operations.length - MOST_OPERATIONS} more operations</p>
          )}
        </div>
      )}
    </section>
  );
}
