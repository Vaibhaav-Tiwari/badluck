import { explain, type Trace } from "badluck";
import { useMemo } from "preact/hooks";
import { formatTime } from "../model/describe.ts";

/** How a failure came about, in the engine's own words. Each step leads to its event. */
export function Story({
  trace,
  cursor,
  onGoto,
}: {
  trace: Trace;
  cursor: number;
  onGoto: (event: number) => void;
}) {
  const story = useMemo(() => {
    try {
      return explain(trace);
    } catch {
      return null; // A trace from a file can be inconsistent in ways only this notices.
    }
  }, [trace]);
  if (story === null) return null;
  const { steps, omitted } = story;
  // The violation comes last, and was seen when the run stopped.
  const eventOf = (i: number) =>
    i === steps.length - 1 ? trace.events.length - 1 : steps[i]!.event;
  let current = -1;
  for (let i = 0; i < steps.length; i++) if (eventOf(i) <= cursor) current = i;
  return (
    <section class="story-of" aria-label="How it came about">
      <h3>How it came about</h3>
      {omitted > 0 && (
        <p class="note">
          The {steps.length} steps that matter most. {omitted} more are left out.
        </p>
      )}
      <ol class="story-steps">
        {steps.map((step, i) => (
          <li
            key={`${step.event} ${step.text}`}
            data-causal={step.causal}
            data-end={i === steps.length - 1}
          >
            <button
              type="button"
              aria-current={i === current ? "step" : undefined}
              onClick={() => onGoto(eventOf(i))}
            >
              <span class="figure">{formatTime(step.t)}</span> <span>{step.text}</span>
            </button>
          </li>
        ))}
      </ol>
      {steps.some((step) => !step.causal) && (
        <p class="note own-story">
          Steps with a dotted edge could not have influenced the program. They are what the check
          saw.
        </p>
      )}
    </section>
  );
}
