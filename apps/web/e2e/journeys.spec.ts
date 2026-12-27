import { exhibits } from "@badluck/museum";
import { expect, test } from "@playwright/test";
import { type Plan, run, type Trace } from "badluck";
import { allFaults, quorum } from "../test/fixtures/quorum.ts";
import {
  clipboardOf,
  debuggerOf,
  dropFile,
  openExhibit,
  wal,
  walSource,
  watchForErrors,
} from "./helpers.ts";

test("home shows a real failure at once, from any directory, without outside help", async ({
  page,
  baseURL,
}) => {
  const errors = watchForErrors(page);
  const foreign: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(baseURL!) && !/^(blob|data):/.test(url)) foreign.push(url);
  });
  const before = Date.now();
  await page.goto("./");
  await expect(page.getByRole("heading", { name: /^Broken after/ })).toBeVisible();
  expect(Date.now() - before).toBeLessThan(5000);
  for (const { title } of exhibits) {
    await expect(page.locator("#museum").getByRole("link", { name: title })).toBeVisible();
  }
  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test("the failure plays by itself, unless the visitor prefers stillness", async ({ browser }) => {
  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    const page = await browser.newPage({ reducedMotion });
    await page.goto("./");
    await expect(debuggerOf(page)).toBeVisible();
    const cursor = async () => Number(await debuggerOf(page).getAttribute("data-cursor"));
    const last = Number(await debuggerOf(page).getAttribute("data-events")) - 1;
    if (reducedMotion === "reduce") {
      expect(await cursor()).toBe(last);
    } else {
      expect(await cursor()).toBeLessThan(last);
      await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
      await expect.poll(cursor, { timeout: 15_000 }).toBe(last);
      await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
    }
    await page.close();
  }
});

for (const { slug, title, broken, fixed, plan } of exhibits) {
  test(`${slug} shows its fix, and both programs can be changed`, async ({ page }) => {
    await page.goto(`./#/museum/${slug}`);
    await expect(page.getByRole("heading", { name: "The fix" })).toBeVisible();
    await page.goto(`./#/playground/${slug}`);
    const tabs = page.getByRole("tab");
    for (const [i, outcome] of [/^Broken after/, "No check failed"].entries()) {
      await tabs.nth(i).click();
      const name = await tabs.nth(i).textContent();
      await expect(page.getByRole("heading", { name: `trouble in ${name}` })).toBeVisible();
      await page.getByRole("textbox", { name: `Code of ${name}` }).click();
      await page.keyboard.press("ControlOrMeta+Home");
      await page.keyboard.type("// mine ");
      await expect(page.getByRole("tab", { name: `${name} (edited)` })).toBeVisible();
      await page.getByRole("button", { name: "Run the known plan" }).click();
      await expect(page.getByRole("heading", { name: outcome })).toBeVisible();
    }
  });

  test(`${slug} behaves in the browser as in Node`, async ({ page }) => {
    await page.goto(`./#/museum/${slug}`);
    await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    const hashes = [(await run(broken, plan)).hash, (await run(fixed, plan)).hash];
    await expect(debuggerOf(page)).toHaveAttribute("data-hash", hashes[0]!);
    await page.getByRole("radio", { name: "The fixed program" }).check();
    await expect(debuggerOf(page)).toHaveAttribute("data-hash", hashes[1]!);
    await expect(page.getByRole("heading", { name: "No check failed" })).toBeVisible();
  });
}

test("a what-if runs, shows both outcomes, and leaves no trace when closed", async ({ page }) => {
  await openExhibit(page);
  const root = debuggerOf(page);
  await page.getByRole("option", { name: "alice sends add to db" }).click();
  await page.getByRole("checkbox", { name: "Only what led here" }).check();
  const snapshot = () =>
    root.evaluate((element) => [
      (element as HTMLElement).dataset.hash,
      (element as HTMLElement).dataset.cursor,
      element.querySelector(".inspector")!.textContent,
      [...element.querySelectorAll("canvas")].map((canvas) => canvas.toDataURL()),
    ]);
  await page.mouse.move(0, 0);
  const before = await snapshot();

  await page.getByRole("button", { name: "Lose it" }).click();
  await expect(page.getByRole("heading", { name: "What if: add from alice" })).toBeVisible();
  await expect(page.getByText("The runs part at 0 ms")).toBeVisible();
  await expect(page.locator(".pane").nth(0)).toContainText("broken after");
  await expect(page.locator(".pane").nth(1)).toContainText("no check failed");
  const edited: Plan = {
    ...wal.plan,
    faults: [...wal.plan.faults, { id: "whatif1", kind: "drop", message: "alice/op1/1>db#add#0" }],
  };
  const expected = (await run(wal.broken, edited)).hash;
  await expect(root).toHaveAttribute("data-hash", expected);

  await page.getByRole("button", { name: "Close what-if" }).click();
  await expect(page.locator(".pane")).toHaveCount(1);
  expect(await snapshot()).toEqual(before);
});

test("taking away the bad luck takes away the failure", async ({ page }) => {
  await openExhibit(page);
  await page.getByRole("button", { name: /^Undo it: db: power fails/ }).click();
  await expect(page.locator(".pane").nth(1)).toContainText("no check failed");
});

test("a node can be crashed at the cursor", async ({ page }) => {
  await openExhibit(page);
  await page.getByRole("button", { name: /^Undo it: db: power fails/ }).click();
  // The new run puts the cursor where the two part, so a click before that would be lost.
  await expect(page.locator(".pane")).toHaveCount(2);
  await page.getByRole("option", { name: "db sends added to alice" }).click();
  await page.getByRole("button", { name: "Crash it" }).click();
  await expect(
    page.getByRole("heading", { name: /What if: without .*; db: power fails/ }),
  ).toBeVisible();
  await expect(page.locator(".pane").nth(1)).toContainText("broken after");
});

test("the disk view tells memory from disk", async ({ page }) => {
  await openExhibit(page);
  const node = page.locator('[data-node="db"]');
  await page.getByRole("option", { name: "db sends added to alice" }).click();
  await expect(node).toContainText("[entry1] in memory only");
  await expect(node.locator('[data-change="added"]')).toContainText("entry1");
  await page.getByRole("option", { name: "db crashes" }).click();
  await expect(node).toContainText("down");
  await expect(node).toContainText("Disk: no files");
  await page.getByRole("radio", { name: "The fixed program" }).check();
  await page.getByRole("option", { name: "alice receives added" }).click();
  await expect(node).toContainText("[entry1] on disk");
});

test("the playground finds a failure and shrinks it to what matters", async ({ page }) => {
  await page.goto(`./#/playground/${wal.slug}`);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.locator(".progress [role=status]")).toContainText("things mattered", {
    timeout: 30_000,
  });
  await expect(page.getByText("Each one left was taken away once more")).toBeVisible();
  await expect(page.locator('.items li[data-gone="false"]')).toHaveCount(2);
  expect(await page.locator('.items li[data-gone="true"]').count()).toBeGreaterThan(0);
  await expect(page.getByRole("heading", { name: /^Broken after/ })).toBeVisible();
});

test("a search that finds nothing says how far it looked, and no more", async ({ page }) => {
  await page.goto(`./#/playground/${wal.slug}`);
  await page.getByRole("tab", { name: "fixed.ts" }).click();
  await page.getByLabel(/^Give up after/).fill("150");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("No violation found in 150 runs.")).toBeVisible();
});

for (const part of ["**/sandbox.html", "**/harness*"]) {
  test(`stopping before ${part.slice(3)} arrives leaves everything usable`, async ({ page }) => {
    const errors = watchForErrors(page);
    let release = () => {};
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = 0;
    await page.route(part, async (route) => {
      if (asked++ === 0) await stalled;
      await route.continue().catch(() => {});
    });
    await page.goto(`./#/playground/${wal.slug}`);
    await page.getByRole("button", { name: "Search" }).click();
    await expect.poll(() => asked).toBe(1);
    await page.getByRole("button", { name: "Stop" }).click();
    await page.getByRole("button", { name: "Run the known plan" }).click();
    release();
    await expect(page.getByRole("heading", { name: /^Broken after/ })).toBeVisible();
    await expect(page.locator("iframe")).toHaveCount(1);
    expect(errors).toEqual([]);
  });
}

test("edited code is what runs, and a link carries it", async ({ page, context }) => {
  const clipboard = await clipboardOf(context);
  await page.goto(`./#/playground/${wal.slug}`);
  const editor = page.getByRole("textbox", { name: "Code of broken.ts" });
  await editor.fill(walSource("fixed.ts"));
  await expect(page.getByRole("tab", { name: "broken.ts (edited)" })).toBeVisible();
  await page.getByRole("button", { name: "Run the known plan" }).click();
  await expect(page.getByRole("heading", { name: "No check failed" })).toBeVisible();

  await page.getByRole("button", { name: "Copy a link to this code" }).click();
  const link = await page.getByRole("textbox", { name: "Link to this run" }).inputValue();
  if (clipboard) expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  const visitor = await context.newPage();
  await visitor.goto(link);
  await expect(visitor.getByRole("note")).toContainText("It has not run");
  await expect(debuggerOf(visitor)).toHaveCount(0);
  await visitor.getByRole("button", { name: "Run the shared plan" }).click();
  await expect(visitor.getByRole("heading", { name: "No check failed" })).toBeVisible();
});

test("a shared plan for the museum's own code opens and runs", async ({ page, context }) => {
  await clipboardOf(context);
  await openExhibit(page);
  await page.getByRole("button", { name: /^Undo it: db: power fails/ }).click();
  const hash = await page.locator('.debugger[data-side="branch"]').getAttribute("data-hash");
  await page.getByRole("button", { name: "Copy a link to this run" }).click();
  const link = await page.getByRole("textbox", { name: "Link to this run" }).inputValue();
  const visitor = await context.newPage();
  await visitor.goto(link);
  await expect(debuggerOf(visitor)).toHaveAttribute("data-hash", hash!);
});

test("code that does not compile gets an explanation", async ({ page }) => {
  await page.goto(`./#/playground/${wal.slug}`);
  const editor = page.getByRole("textbox", { name: "Code of broken.ts" });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("const = ; // typed one key at a time");
  await expect(editor).toContainText("const = ; // typed one key at a time");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("alert")).toContainText("broken.ts");
});

test.describe("case files", () => {
  let trace: Trace;
  test.beforeAll(async () => {
    trace = await run(quorum, allFaults);
  });

  test("open in the debugger, without running anything", async ({ page }) => {
    await page.goto("./#/case");
    await dropFile(page, "my case.json", trace);
    await expect(page.getByRole("heading", { name: "my case.json" })).toBeVisible();
    await expect(debuggerOf(page)).toHaveAttribute("data-hash", trace.hash);
    await expect(page.getByText("there is nothing to run again here")).toBeVisible();
    await expect(page.getByRole("button", { name: "Lose it" })).toHaveCount(0);
  });

  test("can be dropped anywhere", async ({ page }) => {
    await page.goto("./#/case");
    const data = await page.evaluateHandle((text) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([text], "dropped.json", { type: "application/json" }));
      return transfer;
    }, JSON.stringify(trace));
    await page.dispatchEvent("body", "drop", { dataTransfer: data });
    await expect(page.getByRole("heading", { name: "dropped.json" })).toBeVisible();
  });

  test("with a plan for a museum program are run", async ({ page }) => {
    await page.goto("./#/case");
    const { plan, broken } = wal;
    await dropFile(page, "plan.json", JSON.stringify({ scenario: broken.name, plan }));
    await expect(page.getByRole("heading", { name: /^Broken after/ })).toBeVisible();
  });

  test("that are nonsense are refused with a reason", async ({ page }) => {
    await page.goto("./");
    await dropFile(page, "bad.json", "{ nope");
    await expect(page.getByRole("alert")).toContainText("this is not JSON");
    await dropFile(page, "worse.json", JSON.stringify({ ...trace, events: [{ id: 0 }] }));
    await expect(page.getByRole("alert")).toContainText("event 0 is malformed");
  });
});

test("a damaged link says so", async ({ page }) => {
  await page.goto("./#/share/AAAA");
  await expect(page.getByRole("heading", { name: "This link does not work" })).toBeVisible();
});

test("the example is never cut off", async ({ page }) => {
  await page.goto("./#/use");
  for (const width of [1480, 1280, 1000, 375]) {
    await page.setViewportSize({ width, height: 860 });
    const hidden = await page
      .locator(".own pre")
      .evaluate((pre) => pre.scrollWidth - pre.clientWidth);
    expect(hidden, `at ${width} pixels`).toBe(0);
  }
});

test("the story tells values in words", async ({ page }) => {
  await page.goto("./#/museum/lock-without-fencing");
  const story = page.getByRole("region", { name: "How it came about" });
  await expect(story).toContainText("storage received write (job: 1, items: [item1]) from worker1");
  await expect(story).not.toContainText('{"');
});

test("the text beside the fix leaves no hole", async ({ page }) => {
  for (const { slug } of exhibits) {
    await page.goto(`./#/museum/${slug}`);
    const columns = page.locator(".beside > .story");
    await expect(columns).toHaveCount(2);
    // The editor only measures lines that are near the screen.
    await page.setViewportSize({ width: 1280, height: 6000 });
    const ends = () =>
      columns.evaluateAll((all) =>
        all.map((c) => c.lastElementChild!.getBoundingClientRect().bottom),
      );
    await expect
      .poll(async () => {
        const [a, b] = await ends();
        return Math.abs(a! - b!);
      }, slug)
      .toBeLessThan(300);
  }
});
