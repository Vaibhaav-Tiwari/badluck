import { type Exhibit, exhibits } from "@badluck/museum";
import type { Plan, Trace } from "badluck";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Engine, JobError, type Update } from "../engine/host.ts";
import { museumSources } from "../engine/museum.ts";
import type { Job, Tally, Target } from "../engine/protocol.ts";
import { crossOff, type Item } from "../model/crossing.ts";
import type { Edit } from "../model/edits.ts";
import type { Shared } from "../model/share.ts";
import { Debugger } from "./Debugger.tsx";
import { Editor } from "./Editor.tsx";
import { ShareLink } from "./ShareLink.tsx";

type Variant = Target["variant"];

type Status =
  | { is: "idle" }
  | { is: "running" }
  | { is: "searching"; tally: Tally; items: Item[] }
  | { is: "shrinking"; items: Item[]; note: string; runs: number; found: Tally | null }
  | { is: "exhausted"; tally: Tally }
  | { is: "done"; items: Item[]; minimal: boolean | null; found: Tally | null }
  | { is: "failed"; code: string; message: string };

type RunJob = (job: Job, onUpdate: (update: Update) => void) => Promise<void>;

const SHRINK_RUNS = 3000;

/** Code to change, and the machinery to find out what can go wrong with it. */
export function Playground({ exhibit, shared }: { exhibit: Exhibit; shared: Shared | null }) {
  const { slug } = exhibit;
  const [museum, setMuseum] = useState<Record<string, string> | null>(null);
  const [edited, setEdited] = useState<Record<string, string>>(shared?.files ?? {});
  const [variant, setVariant] = useState<Variant>(shared?.variant ?? "broken");
  const [tab, setTab] = useState(`${shared?.variant ?? "broken"}.ts`);
  /** Counts how often a file was put back, which the editor cannot know by itself. */
  const [restored, setRestored] = useState(0);
  const [compare, setCompare] = useState(false);
  const [maxRuns, setMaxRuns] = useState(2000);
  const [seed, setSeed] = useState(1);
  const [status, setStatus] = useState<Status>({ is: "idle" });
  const [shown, setShown] = useState<{ trace: Trace; target: Target } | null>(null);
  const [plan, setPlan] = useState<Plan>(shared?.plan ?? exhibit.plan);
  const engine = useRef<Engine | null>(null);
  engine.current ??= new Engine();
  useEffect(() => () => engine.current?.kill(), []);

  useEffect(() => {
    let wanted = true;
    museumSources().then((all) => wanted && setMuseum(all));
    return () => {
      wanted = false;
    };
  }, []);

  const directory = `exhibits/${slug}/`;
  const names = useMemo(() => {
    const own = Object.keys(museum ?? {}).filter((path) => path.startsWith(directory));
    const order = ["broken.ts", "fixed.ts", "scenario.ts"];
    const files = own.map((path) => path.slice(directory.length));
    // The rest is about the exhibit, not about the program.
    return [
      ...order.filter((n) => files.includes(n)),
      ...files.filter((n) => !order.includes(n) && n !== "index.ts" && n !== "plan.ts").sort(),
    ];
  }, [museum, directory]);
  const original = (name: string) => museum?.[directory + name] ?? "";
  const textOf = (name: string) => edited[name] ?? original(name);
  const changes = Object.fromEntries(
    Object.entries(edited).filter(([name, text]) => museum === null || text !== original(name)),
  );
  const changed = Object.keys(changes);

  const target = (): Target => {
    if (changed.length === 0) return { exhibit: slug, variant, sources: null };
    const sources = { ...museum };
    for (const name of changed) sources[directory + name] = changes[name]!;
    return { exhibit: slug, variant, sources };
  };

  const attempt = useRef(0);
  const busy = ["running", "searching", "shrinking"].includes(status.is);

  /** Runs jobs one after the other, unless the visitor stops them or starts something else. */
  const start = async (work: (run: RunJob, current: Target) => Promise<Status>) => {
    const mine = ++attempt.current;
    engine.current!.kill();
    setShown(null);
    const runJob: RunJob = async (job, onUpdate) => {
      if (mine !== attempt.current) throw new JobError("stopped", "Stopped.");
      await engine.current!.execute(job, (update) => {
        if (mine === attempt.current) onUpdate(update);
      });
    };
    let end: Status;
    try {
      end = await work(runJob, target());
    } catch (error) {
      const code = error instanceof JobError ? error.code : "error";
      end = { is: "failed", code, message: (error as Error).message };
    }
    if (mine === attempt.current) setStatus(end);
  };

  const runPlan = () =>
    start(async (run, current) => {
      setStatus({ is: "running" });
      await run({ kind: "run", target: current, plan }, (update) => {
        if (update.type === "trace") setShown({ trace: update.trace, target: current });
      });
      return { is: "idle" };
    });

  const search = () =>
    start(async (run, current) => {
      let tally: Tally = { runs: 0, events: 0, states: 0, undecided: 0 };
      let found: Trace | null = null;
      setStatus({ is: "searching", tally, items: [] });
      await run({ kind: "search", target: current, seed, maxRuns }, (update) => {
        if (update.type === "searching" || update.type === "exhausted") {
          const { runs, events, states, undecided } = update;
          tally = { runs, events, states, undecided };
        }
        if (update.type === "searching") {
          setStatus({ is: "searching", tally, items: crossOff([], update.plan) });
        } else if (update.type === "trace") {
          found = update.trace;
        }
      });
      if (found === null) return { is: "exhausted", tally };
      const failing: Trace = found;
      let items = crossOff([], failing.plan);
      let minimal: boolean | null = null;
      setStatus({ is: "shrinking", items, note: "Found a failure.", runs: 0, found: tally });
      let best = failing;
      try {
        await run(
          { kind: "shrink", target: current, plan: failing.plan, maxRuns: SHRINK_RUNS },
          (update) => {
            if (update.type === "shrinking") {
              items = crossOff(items, update.plan);
              minimal = update.oneMinimal;
              const { note, runs } = update;
              setStatus({ is: "shrinking", items, note, runs, found: tally });
            } else if (update.type === "trace") {
              best = update.trace;
            }
          },
        );
      } catch (error) {
        if (!(error instanceof JobError) || error.code !== "not-implemented") throw error;
        // The failure is real either way, so show it as it was found.
        minimal = null;
      }
      setShown({ trace: best, target: current });
      setPlan(best.plan);
      return { is: "done", items, minimal, found: tally };
    });

  const stop = () => {
    attempt.current++;
    engine.current!.kill();
    setStatus({ is: "idle" });
  };

  // A link without code of its own only names a plan for the museum's program, which is harmless.
  const harmless = shared !== null && Object.keys(shared.files).length === 0;
  useEffect(() => {
    if (harmless) runPlan();
  }, []);

  const rerun = useCallback(
    async (trace: Trace, edits: Edit[]) => {
      return engine.current!.trace({
        kind: "what-if",
        target: shown!.target,
        plan: trace.plan,
        edits,
      });
    },
    [shown],
  );
  const onShow = useCallback((trace: Trace) => setPlan(trace.plan), []);
  const other = tab === "broken.ts" ? "fixed.ts" : tab === "fixed.ts" ? "broken.ts" : null;

  return (
    <article class="playground">
      <h1>Playground</h1>
      <label class="pick">
        Exhibit{" "}
        <select
          value={slug}
          onChange={(e) => {
            location.hash = `#/playground/${e.currentTarget.value}`;
          }}
        >
          {exhibits.map((e) => (
            <option key={e.slug} value={e.slug}>
              {e.title}
            </option>
          ))}
        </select>
      </label>
      {shared !== null && !harmless && (
        <p class="notice" role="note">
          This link brought its own code: {Object.keys(shared.files).join(", ")}. It has not run.
          When you run it, it stays in a sandbox without access to this page, your data or the
          network.
        </p>
      )}
      <div class="bench">
        <section class="code" aria-label="Code">
          <div class="tabs" role="tablist" aria-label="Files">
            {names.map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                id={`tab-${name}`}
                aria-selected={tab === name}
                aria-controls="file"
                tabIndex={tab === name ? 0 : -1}
                onClick={() => {
                  setTab(name);
                  if (name === "broken.ts") setVariant("broken");
                  if (name === "fixed.ts") setVariant("fixed");
                }}
                onKeyDown={(e) => {
                  const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
                  if (by === undefined) return;
                  const next = names[(names.indexOf(name) + by + names.length) % names.length]!;
                  document.getElementById(`tab-${next}`)?.focus();
                  document.getElementById(`tab-${next}`)?.click();
                }}
              >
                {name}
                {changed.includes(name) && <span> (edited)</span>}
              </button>
            ))}
          </div>
          <div id="file" role="tabpanel" aria-labelledby={`tab-${tab}`}>
            {museum === null ? (
              <p class="loading">Fetching the code…</p>
            ) : (
              <Editor
                name={`${tab} ${restored}`}
                label={`Code of ${tab}`}
                value={textOf(tab)}
                against={compare && other !== null ? textOf(other) : null}
                onChange={(text) => setEdited((all) => ({ ...all, [tab]: text }))}
              />
            )}
          </div>
          <div class="code-options">
            <label>
              <input
                type="checkbox"
                checked={compare}
                disabled={other === null}
                onChange={(e) => setCompare(e.currentTarget.checked)}
              />{" "}
              Compare with {other ?? "the other program"}
            </label>
            {changed.includes(tab) && (
              <button
                type="button"
                class="link"
                onClick={() => {
                  setEdited(({ [tab]: _, ...rest }) => rest);
                  setRestored((n) => n + 1);
                }}
              >
                Put {tab} back
              </button>
            )}
          </div>
        </section>

        <section class="controls" aria-label="Run">
          <h2>Look for trouble in {variant}.ts</h2>
          <div class="edits">
            {busy ? (
              <button type="button" class="primary" onClick={stop}>
                Stop
              </button>
            ) : (
              <>
                <button type="button" class="primary" disabled={museum === null} onClick={search}>
                  Search
                </button>
                <button type="button" disabled={museum === null} onClick={runPlan}>
                  Run the {shared === null ? "known" : "shared"} plan
                </button>
              </>
            )}
          </div>
          <div class="settings">
            <label>
              Give up after{" "}
              <input
                type="number"
                min="1"
                max="100000"
                value={maxRuns}
                onInput={(e) => {
                  const n = e.currentTarget.valueAsNumber;
                  if (Number.isInteger(n) && n > 0) setMaxRuns(Math.min(100_000, n));
                }}
              />{" "}
              runs
            </label>
            <label>
              Seed{" "}
              <input
                type="number"
                min="0"
                value={seed}
                onInput={(e) => {
                  const n = e.currentTarget.valueAsNumber;
                  if (Number.isSafeInteger(n) && n >= 0) setSeed(n);
                }}
              />
            </label>
          </div>
          <Progress status={status} maxRuns={maxRuns} />
        </section>
      </div>
      {shown !== null && (
        <Debugger key={shown.trace.hash} trace={shown.trace} rerun={rerun} onShow={onShow} />
      )}
      <ShareLink shared={{ exhibit: slug, variant, plan, files: changes }} />
    </article>
  );
}

const number = new Intl.NumberFormat("en");

function Progress({ status, maxRuns }: { status: Status; maxRuns: number }) {
  switch (status.is) {
    case "idle":
      return (
        <p class="note">
          A search tries one random plan after another: crashes, lost messages, whatever the
          scenario allows. When one breaks the program, everything that did not matter is crossed
          off.
        </p>
      );
    case "running":
      return <p role="status">Running…</p>;
    case "searching": {
      const { tally, items } = status;
      return (
        <div class="progress">
          <p role="status">Searching</p>
          <progress max={maxRuns} value={tally.runs} aria-label="Runs so far" />
          <TallyLine tally={tally} />
          <p class="note">Trying now:</p>
          <Items items={items} />
        </div>
      );
    }
    case "shrinking":
      return (
        <div class="progress">
          <p role="status">Found one. Crossing off what does not matter</p>
          {status.found !== null && <TallyLine tally={status.found} />}
          <p class="note">
            {status.note} {status.runs > 0 && `${number.format(status.runs)} more runs so far.`}
          </p>
          <Items items={status.items} />
        </div>
      );
    case "exhausted":
      return (
        <div class="progress" role="status">
          <p>No violation found in {number.format(status.tally.runs)} runs.</p>
          <TallyLine tally={status.tally} />
          <p class="note">
            That is all it means. A longer search or another seed may still find one.
          </p>
        </div>
      );
    case "done": {
      const left = status.items.filter((item) => !item.gone).length;
      return (
        <div class="progress">
          <p role="status">
            {left} of {status.items.length} things mattered
          </p>
          {status.found !== null && <TallyLine tally={status.found} />}
          <p class="note">
            {status.minimal === true
              ? "Each one left was taken away once more, and the failure went with it."
              : status.minimal === false
                ? "There may be something left that does not matter: not everything was checked."
                : "This build cannot shrink yet, so this is the failure as it was found."}
          </p>
          <Items items={status.items} />
        </div>
      );
    }
    case "failed":
      return (
        <div class="problem" role="alert">
          <p>
            {status.code === "not-implemented"
              ? "Searching is not part of this build yet. Running the known plan works."
              : status.message}
          </p>
        </div>
      );
  }
}

const TallyLine = ({ tally }: { tally: Tally }) => (
  <p class="tally">
    <span class="figure">{number.format(tally.runs)}</span> {tally.runs === 1 ? "run" : "runs"},{" "}
    <span class="figure">{number.format(tally.events)}</span> events,{" "}
    <span class="figure">{number.format(tally.states)}</span> different states
    {tally.undecided > 0 &&
      `. In ${number.format(tally.undecided)} of them the history was too hard to judge`}
  </p>
);

const MOST_ITEMS = 24;

function Items({ items }: { items: Item[] }) {
  // What is left matters most, so only crossed off ones are ever hidden.
  const room = Math.max(0, MOST_ITEMS - items.filter((item) => !item.gone).length);
  let hidden = Math.max(0, items.filter((item) => item.gone).length - room);
  const rest = hidden;
  const visible = items.filter((item) => !item.gone || hidden-- <= 0);
  return (
    <>
      <ul class="items">
        {visible.map((item) => (
          <li key={`${item.kind} ${item.id}`} data-gone={item.gone} data-kind={item.kind}>
            {item.gone ? (
              <s>
                <span class="sr">Crossed off: </span>
                {item.text}
              </s>
            ) : (
              item.text
            )}
          </li>
        ))}
      </ul>
      {rest > 0 && <p class="note">and {rest} more crossed off</p>}
    </>
  );
}
