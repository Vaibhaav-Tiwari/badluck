import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

export const here = fileURLToPath(new URL("..", import.meta.url));
export const out = `${here}out`;

/** Serves the film to a headless browser. */
export async function openStudio() {
  const server: ViteDevServer = await createServer({
    root: here,
    logLevel: "error",
    server: { host: "127.0.0.1", hmr: false, watch: null },
  });
  await server.listen(0);
  const url = server.resolvedUrls!.local[0]!;
  const browser: Browser = await chromium.launch();
  return {
    async page(): Promise<Page> {
      const page = await browser.newPage();
      page.on("pageerror", (error) => console.error(error));
      await page.goto(url);
      await page.waitForFunction(() => window.frame !== undefined);
      return page;
    },
    async close() {
      await browser.close();
      await server.close();
    },
  };
}

export async function frameAt(page: Page, t: number): Promise<Buffer> {
  const url = await page.evaluate((at) => window.frame!(at), t);
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
}
