import { type Exhibit, exhibits } from "@badluck/museum";
import type { Plan, Trace } from "badluck";
import { useCallback, useEffect, useState } from "preact/hooks";
import { runMuseum } from "../engine/museum.ts";
import type { Target } from "../engine/protocol.ts";
import type { Edit } from "../model/edits.ts";
import type { CaseFile } from "../model/parse.ts";
import SAMPLE from "../sample.ts?raw";
import { Debugger } from "./Debugger.tsx";
import { Editor } from "./Editor.tsx";
import { ShareLink } from "./ShareLink.tsx";
import { Thumbnail } from "./Thumbnail.tsx";

type Loaded = { trace: Trace } | { error: string } | null;

/** Runs a museum program in the sandbox and keeps the result until the arguments change. */
function useMuseumRun(slug: string, variant: Target["variant"], plan: Plan) {
  const [result, setResult] = useState<Loaded>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let wanted = true;
    setResult(null);
    runMuseum(slug, variant, plan).then(
      (trace) => wanted && setResult({ trace }),
      (error: Error) => wanted && setResult({ error: error.message }),
    );
    return () => {
      wanted = false;
    };
  }, [slug, variant, plan, attempt]);
  return [result, useCallback(() => setAttempt((n) => n + 1), [])] as const;
}

export function LiveRun({
  slug,
  variant,
  plan,
  autoplay = false,
  onShow,
}: {
  slug: string;
  variant: Target["variant"];
  plan: Plan;
  autoplay?: boolean;
  onShow?: (trace: Trace) => void;
}) {
  const [result, retry] = useMuseumRun(slug, variant, plan);
  const rerun = useCallback(
    (trace: Trace, edits: Edit[]) => runMuseum(slug, variant, trace.plan, edits),
    [slug, variant],
  );
  if (result === null) return <p class="loading">Running it now, in your browser…</p>;
  if ("error" in result) {
    return (
      <p class="problem" role="alert">
        {result.error}{" "}
        <button type="button" onClick={retry}>
          Try again
        </button>
      </p>
    );
  }
  const { trace } = result;
  return (
    <Debugger
      key={trace.hash}
      trace={trace}
      rerun={rerun}
      autoplay={autoplay}
      {...(onShow && { onShow })}
    />
  );
}

// ---------------------------------------------------------------------------------------------

/** Opens the home page: several nodes, short, and easy to follow. */
export const opening = exhibits.find(({ slug }) => slug === "lock-without-fencing") ?? exhibits[0]!;

export function Home() {
  return (
    <>
      <div class="stock hero" data-room={opening.room}>
        <h1>Bad luck, on demand</h1>
        <p>
          Run a distributed system in one process, find the rare schedule that breaks it, shrink it
          to the few events that matter, and look at every one of them.
        </p>
      </div>
      <section class="live" data-room={opening.room} aria-labelledby="live-title">
        <div class="stock live-head">
          <h2 id="live-title">
            <a href={`#/museum/${opening.slug}`}>{opening.title}</a>
          </h2>
          <p class="summary">{opening.summary}</p>
        </div>
        <LiveRun slug={opening.slug} variant="broken" plan={opening.plan} autoplay />
      </section>
      <Museum />
      <OwnCode />
    </>
  );
}

function Museum() {
  const rooms = [...new Set(exhibits.map((e) => e.room))];
  return (
    <section class="museum" id="museum" aria-labelledby="museum-title">
      <h2 id="museum-title">The museum</h2>
      <p class="lead">
        Real, documented bugs, one room for each kind of trouble. Open one and watch it go wrong,
        then change a message, or the code, and see whether it still does.
      </p>
      <div class="rooms">
        {rooms.map((room) => (
          <div class="stock room" data-room={room} key={room}>
            <h3>{room}</h3>
            <ul>
              {exhibits
                .filter((e) => e.room === room)
                .map((exhibit) => (
                  <Entry key={exhibit.slug} exhibit={exhibit} />
                ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

function Entry({ exhibit }: { exhibit: Exhibit }) {
  const { slug, title, summary, plan, difficulty } = exhibit;
  const [result] = useMuseumRun(slug, "broken", plan);
  const trace = result !== null && "trace" in result ? result.trace : null;
  const nodes = Object.keys(exhibit.broken.nodes).length;
  return (
    <li>
      <Thumbnail trace={trace} />
      <h4>
        <a href={`#/museum/${slug}`}>{title}</a>
      </h4>
      <p>{summary}</p>
      <p class="note">
        {count(nodes, "node")}, {count(plan.faults.length, "misfortune")}, {difficulty} to follow
      </p>
    </li>
  );
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

function OwnCode() {
  return (
    <section class="own" id="use" aria-labelledby="own-title">
      <div>
        <h2 id="own-title">On your own code</h2>
        <p>
          Write each node as a function that gets everything from its <code>env</code>: messages,
          time, randomness and the disk. Say what clients do and what must always hold. badluck
          brings the crashes, lost messages, cut networks and wrong clocks.
        </p>
        <p>
          The program beside this has a bug. It writes the number down but does not sync it, so a
          power failure makes it count the same number twice.
        </p>
        <p>
          <code>check(scenario)</code> in a test looks for such a failure, shrinks it and tells its
          story. On the command line, <code>badluck run counter.scenario.ts</code> does the same and
          saves a case file. Drop that anywhere on this page to look at it. It stays on your
          computer.
        </p>
        <p>
          It does not run programs that open real sockets or files. And when a search finds nothing,
          that means nothing was found in that many runs, not that the program is correct.
        </p>
        <p>
          <a href={`#/playground/${opening.slug}`}>Try it here first</a>, with nothing to install.
        </p>
      </div>
      <pre>
        <code>{SAMPLE.trim()}</code>
      </pre>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------

export function ExhibitPage({ exhibit }: { exhibit: Exhibit }) {
  const [variant, setVariant] = useState<Target["variant"]>("broken");
  const [plan, setPlan] = useState(exhibit.plan);
  const { slug, lookAt, simplifications, odds } = exhibit;
  const onShow = useCallback((trace: Trace) => setPlan(trace.plan), []);
  // These go under the shorter column, so that neither leaves a hole beside the other.
  const longFix = linesAdded(exhibit) > 7;
  const notes = (
    <>
      {simplifications.length > 0 && (
        <>
          <h2>What was left out</h2>
          <ul>
            {simplifications.map((sentence) => (
              <li key={sentence}>{withCode(sentence)}</li>
            ))}
          </ul>
        </>
      )}
      <h2>Sources</h2>
      <ul class="sources">
        {exhibit.sources.map((source) => (
          <li key={source.url}>
            <a href={safeUrl(source.url)} rel="noreferrer">
              {source.title}
            </a>
            <p>{withCode(source.note)}</p>
          </li>
        ))}
      </ul>
    </>
  );
  return (
    <article class="exhibit" data-room={exhibit.room}>
      <header class="stock">
        <p class="room-name">
          <a href="#/museum">The museum</a>, room {exhibit.room}
        </p>
        <h1>{exhibit.title}</h1>
        <p class="summary">{exhibit.summary}</p>
        <fieldset class="variant">
          <legend class="sr">Which program to run</legend>
          {(["broken", "fixed"] as const).map((name) => (
            <label key={name}>
              <input
                type="radio"
                name="variant"
                checked={variant === name}
                onChange={() => setVariant(name)}
              />{" "}
              The {name} program
            </label>
          ))}
        </fieldset>
      </header>
      <LiveRun key={slug} slug={slug} variant={variant} plan={exhibit.plan} onShow={onShow} />
      <ShareLink shared={{ exhibit: slug, variant, plan, files: {} }} />
      <div class="beside">
        <div class="story">
          {lookAt.length > 0 && (
            <>
              <h2>What to look for</h2>
              <ol>
                {lookAt.map((sentence) => (
                  <li key={sentence}>{withCode(sentence)}</li>
                ))}
              </ol>
            </>
          )}
          <h2>What happened</h2>
          {exhibit.story.map((paragraph) => (
            <p key={paragraph}>{withCode(paragraph)}</p>
          ))}
          {odds !== undefined && (
            <p>
              Of {odds.runs.toLocaleString("en")} random plans, {odds.failures.toLocaleString("en")}{" "}
              broke it this way.
            </p>
          )}
          {longFix && notes}
        </div>
        <div class="story">
          <Fix exhibit={exhibit} />
          {!longFix && notes}
        </div>
      </div>
    </article>
  );
}

function linesAdded({ code }: Exhibit): number {
  const before = new Set(code.broken.split("\n"));
  return code.fixed.split("\n").filter((line) => !before.has(line)).length;
}

/** Names between backticks, as in the command line's version of the story, are code. */
const withCode = (text: string) =>
  text.split("`").map((part, i) => (i % 2 === 1 ? <code key={part}>{part}</code> : part));

const safeUrl = (url: string) => (/^https?:\/\//.test(url) ? url : "#/");

function Fix({ exhibit: { slug, code } }: { exhibit: Exhibit }) {
  return (
    <section class="fix">
      <h2>The fix</h2>
      <p>
        Struck out is the broken program, underlined what replaced it.{" "}
        <a href={`#/playground/${slug}`}>Change the code and run it</a>
      </p>
      <Editor
        name={slug}
        label="The fixed program, compared with the broken one"
        value={code.fixed}
        against={code.broken}
        onChange={null}
      />
    </section>
  );
}

// ---------------------------------------------------------------------------------------------

/** A file somebody opened. Nothing in it is executed; only programs of the museum can be rerun. */
export function CasePage({ file, name }: { file: CaseFile; name: string }) {
  const exhibit = exhibits.find((e) => e.slug === file.scenario || e.broken.name === file.scenario);
  const { trace, plan, scenario } = file;
  if (trace === null && exhibit === undefined) {
    return (
      <article class="exhibit">
        <h1>{name}</h1>
        <p class="problem" role="alert">
          This file holds a plan for “{scenario}” but no recorded run, and the code to run it is not
          here. Save the case with its trace, or open it on the command line.
        </p>
      </article>
    );
  }
  return (
    <article class="exhibit" data-room={exhibit?.room}>
      <header class="stock">
        <h1>{name}</h1>
        <p class="summary">
          A run of “{scenario}”. The file was read on this page and sent nowhere.
        </p>
      </header>
      {trace === null ? (
        <LiveRun slug={exhibit!.slug} variant="broken" plan={plan} />
      ) : (
        <Debugger
          key={trace.hash}
          trace={trace}
          rerun={null}
          noRerun="A case file holds what happened, not the program, so there is nothing to run again here. Use the command line, where the code is."
        />
      )}
    </article>
  );
}
