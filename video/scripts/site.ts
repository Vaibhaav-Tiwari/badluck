import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Locator } from "@playwright/test";

/**
 * `pnpm site`: photographs the published website for the README, in light and dark, as
 * `docs/site-*.png`. Nothing is drawn on the pictures. Another address can be given as an argument.
 */
const site = process.argv[2] ?? "https://vaibhaav-tiwari.github.io/badluck/";
const docs = fileURLToPath(new URL("../../docs/", import.meta.url));
const WIDTH = 1000;

const browser: Browser = await chromium.launch();
try {
  for (const scheme of ["light", "dark"] as const) {
    const page = await browser.newPage({
      viewport: { width: WIDTH, height: 1400 },
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
      colorScheme: scheme,
    });
    const shoot = async (name: string, from: Locator, to: Locator, aside = 0) => {
      const [first, last] = [(await from.boundingBox())!, (await to.boundingBox())!];
      const scrolled = await page.evaluate(() => scrollY);
      const left = aside === 0 ? 0 : Math.round(first.x - aside);
      const right =
        aside === 0 ? page.viewportSize()!.width : Math.round(first.x + first.width + aside);
      const y = Math.round(first.y + scrolled - aside);
      const height = Math.round(last.y + last.height + scrolled) - y;
      const path = `${docs}site-${name}-${scheme}.png`;
      const clip = { x: left, y, width: right - left, height };
      await squeeze(await page.screenshot({ clip, fullPage: true }), path);
      console.log(`${name}, ${scheme}: ${Math.round((await stat(path)).size / 1000)} kB`);
    };

    await page.goto(`${site}#/playground/lock-without-fencing`);
    await page.getByRole("button", { name: "Search" }).click();
    await page.getByText("things mattered").waitFor({ timeout: 60_000 });
    await page.getByRole("heading", { name: /^Broken after/ }).waitFor();
    const list = page.locator(".progress");
    await shoot("shrunk", list, list.locator(".items li").nth(13), 14);

    await page.goto(`${site}#/museum/lock-without-fencing`);
    await page.getByRole("button", { name: /^Undo it: worker1/ }).click();
    await page.getByRole("heading", { name: /^What if: without/ }).waitFor();
    await page.mouse.move(0, 0);
    const compared = page.locator(".debugger .stock").first();
    await shoot("what-if", compared, compared);

    await page.setViewportSize({ width: 1200, height: 1400 });
    await page.goto(site);
    await page.locator(".debugger").waitFor();
    const rooms = page.locator("#museum .room");
    // Each exhibit has a small picture of its run, which has to be run first.
    await page.waitForFunction(() => {
      const pictures = document.querySelectorAll("#museum .room li :is(canvas, svg)");
      return pictures.length === 12;
    });
    await shoot("museum", rooms.first(), rooms.nth(2));
    await page.close();
  }
} finally {
  await browser.close();
}

/** The site has few colours, so 256 are enough. */
function squeeze(png: Buffer, path: string) {
  return new Promise<void>((resolve, reject) => {
    const palette = "split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none";
    const args = ["-v", "error", "-y", "-f", "png_pipe", "-i", "-", "-vf", palette, path];
    const child = spawn("ffmpeg", args, { stdio: ["pipe", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg ended with ${code}`)),
    );
    child.stdin.end(png);
  });
}
