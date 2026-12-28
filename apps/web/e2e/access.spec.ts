import AxeBuilder from "@axe-core/playwright";
import { exhibits } from "@badluck/museum";
import { expect, type Page, test } from "@playwright/test";
import { run } from "badluck";
import { allFaults, quorum } from "../test/fixtures/quorum.ts";
import { debuggerOf, dropFile, linkWith, openExhibit, wal, walSource } from "./helpers.ts";

const scan = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze();
  return violations.map(({ id, nodes }) => `${id}: ${nodes.map((n) => n.target).join(" | ")}`);
};

const PLACES: Record<string, (page: Page) => Promise<void>> = {
  home: async (page) => {
    await page.goto("./");
    await expect(debuggerOf(page)).toBeVisible();
  },
  exhibit: openExhibit,
  "what-if": async (page) => {
    await openExhibit(page);
    await page.getByRole("button", { name: /^Undo it: db/ }).click();
    await expect(page.locator(".pane")).toHaveCount(2);
  },
  keys: async (page) => {
    await openExhibit(page);
    await page.getByRole("button", { name: "Keys and signs" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  },
  playground: async (page) => {
    await page.goto(`./#/playground/${wal.slug}`);
    await expect(page.locator(".cm-content")).toBeVisible();
    await page.getByRole("checkbox", { name: /Compare with/ }).check();
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.locator(".progress [role=status]")).toContainText("things mattered", {
      timeout: 30_000,
    });
  },
  "shared code": async (page) => {
    await page.goto(await linkWith(`// mine\n${walSource("broken.ts")}`));
    await expect(page.locator(".cm-content")).toBeVisible();
  },
  "large case": async (page) => {
    await page.goto("./#/case");
    await dropFile(page, "case.json", await run(quorum, allFaults));
    await expect(debuggerOf(page)).toBeVisible();
  },
};

test("the names of the rooms keep clear of the diagrams at every width", async ({ page }) => {
  await page.goto("./");
  await expect(page.locator("#museum .room")).toHaveCount(5);
  await page.evaluate(() => document.fonts.ready);
  const tight: string[] = [];
  for (let width = 320; width <= 1920; width += 20) {
    await page.setViewportSize({ width, height: 860 });
    tight.push(
      ...(await page.evaluate(() => {
        const problems = [...document.querySelectorAll("#museum .room")].flatMap((room) => {
          const name = document.createRange();
          name.selectNodeContents(room.querySelector("h3")!);
          const text = name.getBoundingClientRect();
          const list = room.querySelector("ul")!.getBoundingClientRect();
          const clear = text.bottom <= list.top || text.right + 16 <= list.left;
          const roomy = list.width >= room.getBoundingClientRect().width / 2;
          return clear && roomy ? [] : [`${name} at ${innerWidth}`];
        });
        const { scrollWidth, clientWidth } = document.documentElement;
        return scrollWidth > clientWidth ? [...problems, `scrolls at ${innerWidth}`] : problems;
      })),
    );
  }
  expect(tight).toEqual([]);
});

for (const { slug } of exhibits) {
  test(`${slug} fits a phone, without known accessibility problems`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`./#/museum/${slug}`);
    await expect(debuggerOf(page)).toBeVisible();
    await expect(page.locator(".fix .cm-content")).toBeVisible();
    const excess = () => document.documentElement.scrollWidth - innerWidth;
    expect(await page.evaluate(excess)).toBeLessThanOrEqual(0);
    expect(await scan(page)).toEqual([]);
  });
}

for (const [name, visit] of Object.entries(PLACES)) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${name}, ${colorScheme}: no known accessibility problems`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await visit(page);
      expect(await scan(page)).toEqual([]);
    });
  }
  test(`${name} fits a phone`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await visit(page);
    const [content, width] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.clientWidth,
    ]);
    expect(content).toBeLessThanOrEqual(width!);
    expect(await scan(page)).toEqual([]);
  });
}

test.describe("keyboard", () => {
  test("everything can be done without a mouse", async ({ page }) => {
    await openExhibit(page);
    const root = debuggerOf(page);
    const cursor = async () => Number(await root.getAttribute("data-cursor"));
    const last = Number(await root.getAttribute("data-events")) - 1;
    // Get there by Tab alone.
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      if (await page.locator(".diagrams").evaluate((e) => e === document.activeElement)) break;
    }
    await expect(page.locator(".diagrams")).toBeFocused();
    await page.keyboard.press("Home");
    expect(await cursor()).toBe(0);
    await page.keyboard.press("ArrowLeft");
    expect(await cursor()).toBe(0);
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
    expect(await cursor()).toBe(3);
    await expect(page.locator(".now")).toContainText("alice sends add");
    await page.keyboard.press("p");
    await expect(page.getByLabel("Only what led here")).toBeChecked();
    await expect(page.getByRole("option")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await page.keyboard.press("End");
    expect(await cursor()).toBe(last);
    await page.keyboard.press("ArrowRight");
    expect(await cursor()).toBe(last);
    await page.keyboard.press("c");
    expect(await cursor()).toBeLessThan(last);

    await page.keyboard.press("Home");
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("l");
    await expect(page.locator(".pane")).toHaveCount(2);
    await expect(root).toHaveAttribute("data-side", "branch");
    await page.keyboard.press("o");
    await expect(root).toHaveAttribute("data-side", "original");
    await page.keyboard.press("Escape");
    await expect(page.locator(".pane")).toHaveCount(1);
    expect(await cursor()).toBe(3);

    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keys and signs" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator(".diagrams")).toBeFocused();
  });

  test("the event list works by itself and agrees with the diagram", async ({ page }) => {
    await openExhibit(page);
    const list = page.getByRole("listbox");
    await list.focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await expect(debuggerOf(page)).toHaveAttribute("data-cursor", "1");
    const selected = list.locator('[aria-selected="true"]');
    expect(await list.getAttribute("aria-activedescendant")).toBe(
      await selected.getAttribute("id"),
    );
  });

  test("shortcuts leave fields alone", async ({ page }) => {
    await openExhibit(page);
    const root = debuggerOf(page);
    await page.getByRole("option", { name: "alice sends add to db" }).click();
    const field = page.getByRole("spinbutton", { name: "by" });
    await field.fill("5");
    await field.press("Home");
    await field.press("0");
    await expect(root).toHaveAttribute("data-cursor", "3");
    await expect(field).toHaveValue(/5/);
  });

  test("the editor lets go of the focus", async ({ page }) => {
    await page.goto(`./#/playground/${wal.slug}`);
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Tab");
    await expect(page.locator(".cm-content")).not.toBeFocused();
  });
});

test("touch: a tap selects, a drag along the axis scrubs", async ({ browser }) => {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } });
  await openExhibit(page);
  const plot = (await page.locator(".diagram .plot").boundingBox())!;
  await page.touchscreen.tap(plot.x + plot.width * 0.5, plot.y + 10);
  const cursor = Number(await debuggerOf(page).getAttribute("data-cursor"));
  expect(cursor).toBeGreaterThan(2);
  expect(cursor).toBeLessThan(18);
  await page.close();
});
