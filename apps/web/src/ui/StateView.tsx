import type { DiskFile, Json } from "badluck";
import { useMemo } from "preact/hooks";
import { type Change, type DiffRow, diffJson } from "../model/json-diff.ts";

const MARK: Record<Change, string> = { same: "", added: "+", removed: "−", changed: "≠" };
const SAID: Record<Change, string> = {
  same: "",
  added: "added: ",
  removed: "removed: ",
  changed: "changed: ",
};
const MOST_ROWS = 200;

/** A value, with what differs from the one before it marked by sign, weight and rule. */
export function StateView({ before, after }: { before: Json | undefined; after: Json }) {
  const rows = useMemo(() => {
    const all = diffJson(before === undefined ? after : before, after);
    // The outermost brackets say nothing, unless the whole value was replaced by another kind.
    const [first, last] = [all[0], all.at(-1)];
    const wrapped = first?.bracket != null && last?.depth === 0 && first.change === "same";
    return wrapped ? all.slice(1, -1).map((row) => ({ ...row, depth: row.depth - 1 })) : all;
  }, [before, after]);
  return (
    <div class="state">
      {rows.slice(0, MOST_ROWS).map((row, i) => (
        <Row key={i} row={row} />
      ))}
      {rows.length > MOST_ROWS && <p class="note">{rows.length - MOST_ROWS} more lines</p>}
    </div>
  );
}

function Row({ row }: { row: DiffRow }) {
  const { depth, key, change, bracket, value, was } = row;
  return (
    <div class="row" data-change={change} style={{ paddingLeft: `${depth * 14 + 16}px` }}>
      {change !== "same" && (
        <>
          <span class="mark" aria-hidden="true">
            {MARK[change]}
          </span>
          <span class="sr">{SAID[change]}</span>
        </>
      )}
      {key !== null && <span class="key">{key} </span>}
      {bracket ?? <span class="value">{show(value)}</span>}
      {change === "changed" && (
        <span class="was">
          <span class="sr">, was </span>
          <s>{show(was)}</s>
        </span>
      )}
    </div>
  );
}

const show = (value: Json) => {
  const text = JSON.stringify(value) ?? "";
  return text.length > 400 ? `${text.slice(0, 399)}…` : text;
};

/** Enough of a file to see what its end looks like. */
const TAIL = 160;

/** What is on the platter, and what only the operating system knows so far. */
export function DiskView({ files }: { files: DiskFile[] }) {
  if (files.length === 0) return <p class="note">Disk: no files</p>;
  return (
    <dl class="disk">
      {files.map(({ path, current, durable }) => (
        <div key={path}>
          <dt>{path}</dt>
          <dd>
            <Contents current={current} durable={durable} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Contents({ current, durable }: Omit<DiskFile, "path">) {
  if (current !== null && durable !== null && current.startsWith(durable)) {
    const pending = current.slice(durable.length);
    return (
      <>
        <Durable text={durable} />
        {pending !== "" && <Buffered text={pending} />}
      </>
    );
  }
  return (
    <>
      {durable === null ? null : <Durable text={durable} />}
      {current === null ? (
        <span class="note">removed, but not yet on the disk</span>
      ) : (
        <Buffered text={current} />
      )}
    </>
  );
}

const tail = (text: string) => (text.length > TAIL ? `…${text.slice(-TAIL)}` : text);

const Durable = ({ text }: { text: string }) => (
  <span class="durable">
    <code>{text === "" ? "(empty)" : tail(text)}</code> <small>on disk</small>
  </span>
);
const Buffered = ({ text }: { text: string }) => (
  <span class="buffered">
    <code>{text === "" ? "(empty)" : tail(text)}</code> <small>in memory only</small>
  </span>
);
