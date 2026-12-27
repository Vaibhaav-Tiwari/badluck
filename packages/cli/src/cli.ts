import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, styleText } from "node:util";
import { describeFault, describeOp, explain, type Trace, thrownAt } from "badluck";
import { diagram, type Paint } from "./diagram.ts";
import { type CaseFile, findExhibit, parseSource, readCase, type Source } from "./load.ts";
import { HarnessError, replayInWorker, searchInWorkers, shrinkInWorker } from "./pool.ts";
import { template } from "./template.ts";
import { UsageError } from "./usage-error.ts";

const HELP = `Usage: badluck <command>

Commands:
  run <file>          Search for a plan that breaks a scenario, and shrink it
  replay <case.json>  Run a saved failure again
  shrink <case.json>  Reduce a saved failure to what matters
  museum [name]       List documented bugs, or show one
  init                Write an example scenario to start from

<file> is a .ts or .js module that exports a scenario, or museum:<name>[:fixed].

Options for run:
  --runs <n>          Plans to try (default 1000, or no limit with --time)
  --time <t>          Stop after this long: 30s, 5m
  --seed <n>          Where to start (default 1). The same seed gives the same search
  --workers <n>       Threads (default 1). With several, which one finds a bug first may vary
  --no-guided         Only random plans, without learning from earlier runs
  --scenario <name>   Which scenario, if the file exports several
  --no-shrink         Save the failure as it was found
  --out <file>        Where to save the failure (default badluck-cases/<scenario>-<hash>.json)

Options for shrink:
  --out <file>        Where to save the result (default <case>.min.json)

Options for all:
  --json              Print one JSON object instead of text
  --stall <t>         Give up if nothing happens for this long (default 60s)
  --help, --version

Exit code: 0 no violation found, 1 violation, 2 usage or harness error.
"No violation found" says something about the runs that were made. It is not a proof.
`;

const OPTIONS = {
  runs: { type: "string" },
  time: { type: "string" },
  seed: { type: "string" },
  workers: { type: "string" },
  guided: { type: "boolean" },
  shrink: { type: "boolean" },
  scenario: { type: "string" },
  out: { type: "string" },
  stall: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

const COMMON = ["json", "stall", "help", "version"];
const ALLOWED: Record<string, readonly string[]> = {
  run: ["runs", "time", "seed", "workers", "guided", "shrink", "scenario", "out"],
  replay: [],
  shrink: ["out"],
  museum: [],
  init: [],
};

type Options = ReturnType<typeof parse>["values"];

function parse(args: string[]) {
  return parseArgs({ args, options: OPTIONS, allowPositionals: true, allowNegative: true });
}

/** Runs a command and returns the exit code. */
export async function main(args: string[]): Promise<number> {
  try {
    return await dispatch(args);
  } catch (error) {
    const { message, stack } = error as Error;
    const isExpected = error instanceof UsageError || error instanceof HarnessError;
    if (args.includes("--json")) {
      const code = error instanceof HarnessError ? error.code : null;
      const kind = error instanceof UsageError ? "usage" : "harness";
      printJson({ result: "error", kind, code, message });
    } else {
      process.stderr.write(`badluck: ${isExpected ? message : stack}\n`);
    }
    return 2;
  }
}

async function dispatch(args: string[]): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    throw new UsageError(`${(error as Error).message}\nSee badluck --help.`);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    process.stdout.write(`${JSON.parse(manifest).version}\n`);
    return 0;
  }
  const [command, target, ...extra] = positionals;
  if (command === undefined) throw new UsageError(`which command?\n\n${HELP}`);
  const allowed = Object.hasOwn(ALLOWED, command) ? ALLOWED[command] : undefined;
  if (allowed === undefined) {
    throw new UsageError(`unknown command "${command}"\nSee badluck --help.`);
  }
  const wrong = Object.keys(values).find((name) => ![...COMMON, ...allowed].includes(name));
  if (wrong !== undefined) throw new UsageError(`"${command}" has no option --${wrong}`);
  if (extra.length > 0) throw new UsageError(`what is "${extra[0]}"?\nSee badluck --help.`);

  switch (command) {
    case "run":
      if (target === undefined) throw new UsageError("which file? badluck run <file>");
      return runCommand(target, values);
    case "replay":
      if (target === undefined) throw new UsageError("which case? badluck replay <case.json>");
      return replayCommand(target, values);
    case "shrink":
      if (target === undefined) throw new UsageError("which case? badluck shrink <case.json>");
      return shrinkCommand(target, values);
    case "museum":
      return target === undefined ? museumList(values) : museumShow(target, values);
    default:
      if (target !== undefined) throw new UsageError("init needs no argument");
      return initCommand(values);
  }
}

// ---------------------------------------------------------------------------------------------
// Commands

async function runCommand(target: string, options: Options): Promise<number> {
  const time = options.time === undefined ? null : duration("time", options.time);
  const runs =
    options.runs !== undefined
      ? integer("runs", options.runs, 1)
      : time === null
        ? 1000
        : Number.POSITIVE_INFINITY;
  const seed = integer("seed", options.seed ?? "1", Number.MIN_SAFE_INTEGER);
  const workers = integer("workers", options.workers ?? "1", 1);
  if (workers > 256) throw new UsageError("--workers must be at most 256");
  const guided = options.guided ?? true;
  const limits = limitsOf(options);
  const source = parseSource(target, options.scenario ?? null);
  const started = performance.now();
  const seconds = () => Math.round((performance.now() - started) / 100) / 10;

  const status = statusLine(options);
  const { counts, found } = await searchInWorkers(
    source,
    { seed, runs, time, guided, workers },
    limits,
    ({ runs, states }) =>
      status.show(`${runs} runs, ${states} different states, ${seconds()} s. No violation yet`),
  ).finally(status.clear);

  if (found === null) {
    if (counts.runs === 0) {
      throw new HarnessError(
        "the time was up before the first run, so nothing was checked",
        "undecided",
      );
    }
    if (counts.undecided === counts.runs) {
      throw new HarnessError(
        "the linearizability checker gave up on the history of every run, so nothing was " +
          "checked. Use fewer operations or clients, or give the model a key().",
        "undecided",
      );
    }
    if (options.json) {
      printJson({ result: "none", ...counts, seed, seconds: seconds() });
      return 0;
    }
    const undecided =
      counts.undecided === 0
        ? ""
        : `In ${counts.undecided} of them the linearizability checker gave up, so those say little.\n`;
    print(
      `${paint(`No violation found in ${counts.runs} runs`, "good")} ` +
        `(seed ${seed}, ${seconds()} s, ${counts.events} events, ${counts.states} different states).\n` +
        `${undecided}This is not a proof: other plans may still break it.`,
    );
    return 0;
  }

  let { trace } = found;
  let shrunk: CaseFile["shrunk"] = null;
  if (options.shrink ?? true) {
    try {
      const result = await shrinkInWorker(source, trace, limits, (runs, parts) =>
        status.show(`Found a violation. Shrinking: ${parts} parts left after ${runs} runs`),
      ).finally(status.clear);
      trace = result.trace;
      shrunk = { oneMinimal: result.oneMinimal, removals: result.removals };
    } catch (error) {
      // What was found is still true, unless it turns out not to be repeatable.
      if (!(error instanceof HarnessError) || error.code === "divergence") throw error;
      warn(`the violation could not be shrunk: ${error.message}`);
    }
  }
  const file = trySaving(
    options.out ?? join("badluck-cases", `${slug(trace.scenario)}-${trace.hash.slice(0, 8)}.json`),
    { source, trace, shrunk },
  );
  return reportViolation(options, trace, shrunk, {
    file,
    isNew: true,
    found: `Found in run ${counts.runs} (seed ${found.seed}, ${seconds()} s).`,
    fields: { ...counts, seed: found.seed, seconds: seconds() },
  });
}

async function replayCommand(target: string, options: Options): Promise<number> {
  const saved = readCase(target);
  const source = sourceOf(saved, target);
  const { trace, reproduced } = await replayInWorker(source, saved.trace, limitsOf(options));
  if (trace.stats.linearizability === "unknown") {
    throw new HarnessError(
      "the linearizability checker gave up on the history, so whether the violation still happens " +
        "is not known",
      "undecided",
    );
  }
  if (trace.violation === null) {
    // Message faults name messages, which may have other names since the code changed.
    const { unusedFaults } = trace.stats;
    if (options.json) {
      printJson({ result: "none", scenario: trace.scenario, reproduced, unusedFaults });
    } else {
      print(
        `${paint("The violation does not happen any more", "good")} under this plan.\n` +
          "The code has changed since the case was saved. To look for other plans that break it, " +
          "search again.",
      );
      if (unusedFaults.length > 0) {
        print(
          `Note that ${unusedFaults.join(", ")} had no effect this time, so this may say little.`,
        );
      }
    }
    return 0;
  }
  const found = reproduced
    ? "Reproduced exactly."
    : "There is a violation, but the run differs from the saved one: the code has changed.";
  // What was found out about the parts holds only for the code of that time.
  return reportViolation(options, trace, reproduced ? saved.shrunk : null, {
    file: target,
    isNew: false,
    found,
    fields: { reproduced },
  });
}

async function shrinkCommand(target: string, options: Options): Promise<number> {
  const saved = readCase(target);
  const source = sourceOf(saved, target);
  const status = statusLine(options);
  const { trace, oneMinimal, removals } = await shrinkInWorker(
    source,
    saved.trace,
    limitsOf(options),
    (runs, parts) => status.show(`Shrinking: ${parts} parts left after ${runs} runs`),
  ).finally(status.clear);
  const shrunk = { oneMinimal, removals };
  const file = trySaving(options.out ?? target.replace(/(\.min)?\.json$|$/, ".min.json"), {
    source,
    trace,
    shrunk,
  });
  const size = (t: Trace) => t.plan.ops.length + t.plan.faults.length;
  const found = `Shrunk from ${size(saved.trace)} operations and faults to ${size(trace)}.`;
  return reportViolation(options, trace, shrunk, { file, isNew: true, found, fields: {} });
}

async function museumList(options: Options): Promise<number> {
  const { exhibits } = await import("@badluck/museum");
  if (options.json) {
    printJson(exhibits.map(({ slug, title, room, summary }) => ({ slug, title, room, summary })));
    return 0;
  }
  const rooms = new Map<string, string[]>();
  for (const { slug, title, room, summary } of exhibits) {
    const lines = rooms.get(room) ?? [];
    lines.push(`  ${slug}\n    ${title}. ${summary}`);
    rooms.set(room, lines);
  }
  print([...rooms].map(([room, lines]) => `${room}\n${lines.join("\n")}`).join("\n\n"));
  print("\nShow one with: badluck museum <name>\nLet it be found: badluck run museum:<name>");
  return 0;
}

async function museumShow(slug: string, options: Options): Promise<number> {
  const exhibit = await findExhibit(slug);
  const { demonstrate } = await import("./museum.ts");
  const broken = await demonstrate(exhibit);
  const { title, summary, story, sources, plan } = exhibit;
  if (options.json) {
    const explanation = explain(broken);
    const { violation } = broken;
    printJson({ slug, title, summary, story, sources, plan, violation, explanation });
    return 0;
  }
  print(
    [
      paint(title, "title"),
      "",
      ...story.flatMap((paragraph) => [wrap(paragraph), ""]),
      "Sources:",
      ...sources.map(({ title, url }) => `  ${title}\n  ${url}`),
      "",
      failure(broken, null),
      "",
      `The fixed version under the same plan: ${paint("no violation", "good")}.`,
      "",
      `Let it be found by a search:  badluck run museum:${slug}`,
      `And the same with the fix:    badluck run museum:${slug}:fixed`,
    ].join("\n"),
  );
  return 0;
}

function initCommand(options: Options): number {
  const file = "counter.scenario.ts";
  try {
    writeFileSync(file, template, { flag: "wx" });
  } catch (error) {
    if ((error as { code?: string }).code !== "EEXIST") throw error;
    throw new UsageError(`${file} already exists. Nothing was changed.`);
  }
  if (options.json) printJson({ result: "created", file });
  else print(`Wrote ${file}. It has a bug. Find it with:\n\n  badluck run ${file}`);
  return 0;
}

// ---------------------------------------------------------------------------------------------
// Case files

function saveCase(file: string, content: Omit<CaseFile, "format" | "version">): void {
  const { trace, shrunk } = content;
  let { source } = content;
  if ("file" in source) {
    const path = relative(dirname(resolve(file)), source.file)
      .split(sep)
      .join("/");
    source = { ...source, file: path };
  }
  // Stack traces are full of paths of this machine.
  const { stack: _, ...violation } = trace.violation!;
  const saved: CaseFile = {
    format: "badluck-case",
    version: 1,
    source,
    shrunk,
    trace: { ...trace, violation },
  };
  mkdirSync(dirname(resolve(file)), { recursive: true });
  writeFileSync(file, `${JSON.stringify(saved, null, 1)}\n`);
}

/** Returns the path, or `null` if it did not work, which is no reason to keep the result secret. */
function trySaving(file: string, content: Parameters<typeof saveCase>[1]): string | null {
  try {
    saveCase(file, content);
    return file;
  } catch (error) {
    warn(`the failure could not be saved: ${(error as Error).message}`);
    return null;
  }
}

function sourceOf({ source }: CaseFile, caseFile: string): Source {
  if ("museum" in source) return source;
  return { ...source, file: resolve(dirname(caseFile), source.file) };
}

function slug(name: string): string {
  return name.replace(/[^\w.-]+/g, "-").slice(0, 60);
}

// ---------------------------------------------------------------------------------------------
// Output

function reportViolation(
  options: Options,
  trace: Trace,
  shrunk: CaseFile["shrunk"],
  about: { file: string | null; isNew: boolean; found: string; fields: object },
): number {
  const replay = about.file === null ? null : `badluck replay ${quote(about.file)}`;
  if (options.json) {
    const { scenario, plan, violation, hash } = trace;
    printJson({
      result: "violation",
      scenario,
      ...about.fields,
      violation,
      plan,
      hash,
      oneMinimal: shrunk?.oneMinimal ?? false,
      removals: shrunk?.removals ?? [],
      explanation: explain(trace),
      caseFile: about.file,
      replay,
    });
  } else {
    print(`${failure(trace, shrunk)}\n\n${about.found}`);
    if (about.isNew && replay !== null)
      print(`Saved as ${about.file}. To run it again:\n\n  ${replay}`);
  }
  return 1;
}

function failure(trace: Trace, shrunk: CaseFile["shrunk"]): string {
  const { plan } = trace;
  const { kind, name, message, t } = trace.violation!;
  const headline = {
    invariant: `"${name}" is violated`,
    eventually: `"${name}" still does not hold at the end`,
    linearizability: "The history is not linearizable",
    exception: `Uncaught ${name}`,
  }[kind];
  const parts = [...plan.ops.map(describeOp), ...plan.faults.map(describeFault)];
  const { steps, omitted } = explain(trace);
  const width = Math.max(...steps.map(({ t }) => String(t).length));
  const qualifier = shrunk?.oneMinimal ? " Without any one of these it does not happen." : "";
  const place = thrownAt(trace.violation!);
  return [
    paint(`✗ ${headline}`, "bad"),
    `  ${message} (at ${t} ms)`,
    ...(place === null ? [] : [`  thrown at ${nearby(place)}`]),
    "",
    parts.length === 0
      ? "It happens without any operation or fault."
      : `${paint("What it takes.", "title")}${qualifier}`,
    ...parts.map((part) => `  • ${part}`),
    "",
    diagram(trace, { width: columns() }, paint),
    "",
    paint("What happened", "title") +
      (omitted > 0 ? ` (${omitted} less important steps left out)` : ""),
    ...steps.map(
      ({ t, text, event }) =>
        `  ${paint(`${String(t).padStart(width)} ms`, "dim")}  ${text} ${paint(`#${event}`, "dim")}`,
    ),
  ].join("\n");
}

/** A place in the code, by a path relative to here if that is shorter. */
function nearby(place: string): string {
  if (!place.startsWith("file://")) return place;
  const [, url = "", position = ""] = /^(.*?)(:\d+:\d+)$/.exec(place) ?? [];
  const path = fileURLToPath(url);
  const local = relative(process.cwd(), path);
  return `${local.length < path.length ? local : path}${position}`;
}

const STYLES = { bad: "red", good: "green", dim: "dim", title: "bold" } as const;

/** Colours, unless NO_COLOR is set or the output is not a terminal. */
function paint(text: string, role: Parameters<Paint>[1] | "title"): string {
  if (process.env.NO_COLOR) return text;
  return styleText(STYLES[role], text, { stream: process.stdout });
}

function columns(): number {
  return Math.min(140, Math.max(60, process.stdout.columns ?? 100));
}

/** One line that is overwritten as work goes on. Nothing unless a person is watching. */
function statusLine(options: Options) {
  const active = process.stderr.isTTY === true && !options.json;
  return {
    show: (text: string) => {
      if (active) process.stderr.write(`\r\u001b[K${text.slice(0, columns() - 1)}`);
    },
    clear: () => {
      if (active) process.stderr.write("\r\u001b[K");
    },
  };
}

function warn(text: string): void {
  process.stderr.write(`badluck: ${text}\n`);
}

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function wrap(text: string): string {
  const lines = [""];
  for (const word of text.split(" ")) {
    if (lines.at(-1)!.length + word.length >= 80) lines.push("");
    lines.push(`${lines.pop()} ${word}`.trimStart());
  }
  return lines.join("\n");
}

/** So that the path can be pasted into a shell. */
function quote(path: string): string {
  return /^[\w./@%+=:,-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}

// ---------------------------------------------------------------------------------------------
// Options

function integer(name: string, text: string, min: number): number {
  const value = Number(text);
  if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(value) || value < min) {
    throw new UsageError(
      `--${name} must be an integer${min > 0 ? ` of at least ${min}` : ""}, not "${text}"`,
    );
  }
  return value;
}

/** `30`, `30s`, `1.5m` or `500ms`, in ms. */
function duration(name: string, text: string): number {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(text);
  const ms = Number(match?.[1]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[match?.[2] ?? "s"]!;
  // Beyond that, timers fire at once.
  if (match === null || ms <= 0 || ms > 2 ** 31 - 1) {
    throw new UsageError(`--${name} must be a time like 30s or 5m, not "${text}"`);
  }
  return ms;
}

function limitsOf({ stall = "60s" }: Options) {
  return { stall: duration("stall", stall) };
}
