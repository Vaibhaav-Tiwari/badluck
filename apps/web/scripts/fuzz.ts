// Explores the debugger with Bombadil: node scripts/fuzz.ts [seconds] [output directory]
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exhibits } from "@badluck/museum";
import { diskAt, type Json, run } from "badluck";

const seconds = Number(process.argv[2] ?? 60);
const output = process.argv[3] ?? mkdtempSync(join(tmpdir(), "badluck-fuzz-"));
const { slug, broken, plan } = exhibits.find((e) => e.slug === "wal-ack-before-fsync")!;

// What the page must show at each event, worked out here from the raw events.
const trace = await run(broken, plan);
const leaves = (value: Json): string[] =>
  typeof value === "object" && value !== null && Object.keys(value).length > 0
    ? Object.values(value).flatMap(leaves)
    : [JSON.stringify(value)];
let [up, life, state] = [false, 0, null as Json];
const expected = trace.events.map((event) => {
  if (event.node === "db") {
    if (event.kind === "boot") [up, life] = [true, event.incarnation];
    if (event.kind === "crash") [up, state] = [false, null];
    if (event.kind === "observe") state = event.state;
  }
  const files = diskAt(trace, "db", event.id);
  const pending = files.map((f) => (f.current ?? "").slice((f.durable ?? "").length));
  return {
    status: [`${up ? "up" : "down"}${life > 0 ? `, life ${life + 1}` : ""}`],
    values: state === null ? [] : leaves(state),
    durable: files.flatMap((f) => (f.durable === null ? [] : [f.durable || "(empty)"])),
    buffered: pending.filter((text) => text !== ""),
  };
});
writeFileSync(
  new URL("../fuzz/expected.ts", import.meta.url),
  `// Written by scripts/fuzz.ts.\nexport const hash = ${JSON.stringify(trace.hash)};\n` +
    `export const expected = ${JSON.stringify(expected, null, 2)};\n`,
);

const port = Number(process.env.PORT ?? 4321);
const server = spawn("node", ["e2e/serve.ts", String(port)], { stdio: "inherit" });
const url = `http://localhost:${port}/deep/path/#/museum/${slug}`;
const args = [
  "browser",
  "test",
  "--headless",
  "--time-limit",
  `${seconds}s`,
  "--exit-on-violation",
];
// Bombadil rewrites inline scripts to measure coverage, and the sandbox rightly refuses to run
// a script that was tampered with.
args.push("--instrument-javascript", "files");

// In Bombadil's browser the sandbox frame often never finishes loading, for reasons on its side.
// Such a run says nothing about the debugger, so it does not count.
let code = 1;
for (let attempt = 1; attempt <= 8; attempt++) {
  const trace = join(output, `trace-${attempt}`);
  const fuzz = spawnSync(
    "node_modules/.bin/bombadil",
    [...args, "--output-path", trace, url, "fuzz/debugger.ts"],
    { encoding: "utf8", maxBuffer: 2 ** 28 },
  );
  const said = fuzz.stdout + fuzz.stderr;
  if (said.includes("theDebuggerOpens was violated")) {
    console.log(`Attempt ${attempt}: the debugger never opened, trying again.`);
    continue;
  }
  code = fuzz.status ?? 1;
  const lines = said.split("\n");
  const found = lines.findIndex((line) => line.includes("was violated"));
  console.log(lines.slice(found === -1 ? -12 : found).join("\n"));
  console.log(reached(trace));
  break;
}
server.kill();
process.exitCode = code;

type Seen = { inBranch?: boolean; hash?: string; cursor?: number } | null;

/** What the run got to see, so that "no violation" can be judged. */
function reached(directory: string): string {
  const cursors = new Set<number>();
  let [states, inBranch, closed, before] = [0, 0, 0, false];
  for (const line of readFileSync(join(directory, "trace.jsonl"), "utf8").trim().split("\n")) {
    const { snapshots } = JSON.parse(line) as { snapshots: { name: string; value: Seen }[] };
    const value = (name: string) => snapshots.find((s) => s.name === name)?.value;
    states++;
    const branch = value("restored")?.inBranch === true;
    if (branch) inBranch++;
    else if (before) closed++;
    before = branch;
    const view = value("view");
    if (view?.hash === trace.hash) cursors.add(view.cursor!);
  }
  return (
    `${states} states; original run seen at ${cursors.size} of ${trace.events.length} events; ` +
    `${inBranch} states in a what-if; ${closed} what-ifs closed.`
  );
}
