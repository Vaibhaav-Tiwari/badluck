import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { exhibits } from "@badluck/museum";
import { check, type Plan, run, type Trace } from "badluck";
import { describe, expect, test } from "vitest";
import { execute } from "../src/engine/jobs.ts";
import type { Job, Report } from "../src/engine/protocol.ts";
import { scenario } from "../src/sample.ts";

const museum = new URL("../../../packages/museum/src/", import.meta.url);

/** Every source of an exhibit, by path, as the page hands them to the sandbox. */
function sourcesOf(slug: string): Record<string, string> {
  const directory = `exhibits/${slug}/`;
  return Object.fromEntries(
    readdirSync(new URL(directory, museum)).map((name) => [
      directory + name,
      readFileSync(new URL(directory + name, museum), "utf8"),
    ]),
  );
}

const evaluate = (code: string) =>
  new Function("exports", "require", code) as (e: object, r: (from: string) => unknown) => void;

async function reports(job: Job): Promise<Report[]> {
  const all: Report[] = [];
  await execute(
    1,
    job,
    evaluate,
    (report) => all.push(report),
    () => performance.now(),
  );
  return all;
}
async function traceOf(job: Job): Promise<Trace> {
  const all = await reports(job);
  const report = all.find((r) => r.type === "trace");
  if (report?.type !== "trace") throw new Error(JSON.stringify(all));
  return report.trace as Trace;
}

test("the sandbox page allows exactly its own script", () => {
  const html = readFileSync(new URL("../public/sandbox.html", import.meta.url), "utf8");
  const [, script] = /<script>([\s\S]*?)<\/script>/.exec(html)!;
  const hash = createHash("sha256").update(script!).digest("base64");
  const [, policy] = /Content-Security-Policy" content="([^"]*)"/.exec(html)!;
  expect(policy).toBe(`default-src 'none'; script-src 'sha256-${hash}' blob:; worker-src blob:`);
});

describe.each(exhibits)("$slug", ({ slug, broken, fixed, plan }) => {
  test("compiled from source, behaves exactly as built in", async () => {
    for (const [variant, scenario] of [
      ["broken", broken],
      ["fixed", fixed],
    ] as const) {
      const target = { exhibit: slug, variant, sources: sourcesOf(slug) };
      const trace = await traceOf({ kind: "run", target, plan });
      expect(trace.hash).toBe((await run(scenario, plan)).hash);
    }
  });
});

describe("edited code", () => {
  const slug = "wal-ack-before-fsync";
  const { plan } = exhibits.find((e) => e.slug === slug)!;
  const job = (edit: (code: string) => string, name = "broken.ts"): Job => {
    const sources = sourcesOf(slug);
    const path = `exhibits/${slug}/${name}`;
    const changed = edit(sources[path]!);
    expect(changed).not.toBe(sources[path]);
    sources[path] = changed;
    return {
      kind: "run",
      target: { exhibit: slug, variant: "broken", sources },
      plan: plan as Plan,
    };
  };

  test("is what runs", async () => {
    const repair = (code: string) =>
      code.replace("entries.push", 'await env.disk.fsync("wal");\n    entries.push');
    expect((await traceOf(job(repair))).violation).toBe(null);
  });

  test.each([
    ["a syntax error", (code: string) => `${code}\nconst = 5;`, "broken.ts: "],
    ["a missing file", (code: string) => `import "./nowhere.ts";\n${code}`, "there is no file"],
    ["a package", (code: string) => `import fs from "node:fs";\nfs;\n${code}`, 'imports "node:fs"'],
    ["a throw while loading", (code: string) => `throw new Error("boo");\n${code}`, "Error: boo"],
    [
      "real time",
      (code: string) => code.replace("env.onMessage", "Date.now();\n  env.onMessage"),
      "Date.now()",
    ],
  ])("with %s fails with an explanation", async (_what, edit, message) => {
    const [report] = await reports(job(edit));
    expect(report).toMatchObject({ type: "failed", message: expect.stringContaining(message) });
  });
});

test("the program on the home page has the bug that the text beside it describes", async () => {
  const story = check(scenario, { runs: 200 });
  await expect(story).rejects.toThrow("two requests got the same number");
  await expect(story).rejects.toMatchObject({
    trace: { plan: { faults: [{ kind: "crash", disk: "lose-unsynced" }] } },
  });
});
