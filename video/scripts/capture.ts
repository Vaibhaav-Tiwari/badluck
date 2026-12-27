import { mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Locator } from "@playwright/test";
import { createServer } from "vite";
import { encodeShare } from "../../apps/web/src/model/share.ts";
import { unlucky } from "../src/runs.ts";
import { out } from "./studio.ts";

/**
 * Films the real website: the run of the film, opened from a share link, stepped through event by
 * event, and then compared with the run without the freeze. Nothing in these pictures is drawn.
 */
export async function capture(): Promise<void> {
  const root = fileURLToPath(new URL("../../apps/web", import.meta.url));
  const folder = `${out}/screens`;
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  const server = await createServer({
    root,
    logLevel: "error",
    server: { host: "127.0.0.1", hmr: false, watch: null },
  });
  let browser: Browser | null = null;
  try {
    await server.listen(0);
    browser = await chromium.launch();
    const page = await browser.newPage({
      viewport: { width: 1280, height: 1400 },
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
      colorScheme: "light",
    });
    const plan = unlucky.plan;
    const link = await encodeShare({
      exhibit: "lock-without-fencing",
      variant: "broken",
      plan,
      files: {},
    });
    await page.goto(`${server.resolvedUrls!.local[0]}#/share/${link}`);
    const shoot = async (panel: Locator, name: string) => {
      const box = (await panel.boundingBox())!;
      const clip = { x: 0, y: Math.round(box.y), width: 1280, height: Math.round(box.height) };
      await page.screenshot({ path: `${folder}/${name}.png`, clip });
    };
    const panel = page.locator(".debugger .stock").first();
    await panel.waitFor();
    await page.getByRole("button", { name: "First event" }).click();
    // Far enough apart to see the cursor move, up to the violation.
    const events = unlucky.events.length;
    for (let i = 0; i < events - 1; i++) {
      if (i % 3 === 0) await shoot(panel, `1-${String(i).padStart(3, "0")}`);
      await page.getByRole("button", { name: "Next event" }).click();
    }
    await shoot(panel, "1-end");
    await page.getByRole("button", { name: /^Undo it: worker2/ }).click();
    await page.getByRole("heading", { name: /^What if: without/ }).waitFor();
    await page.getByRole("button", { name: "Last event" }).first().click();
    await shoot(page.locator(".debugger .stock").first(), "2-end");
  } finally {
    await browser?.close();
    await server.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await capture();
