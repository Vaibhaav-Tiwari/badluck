import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { hashes } from "./parity-entry.ts";

test("the engine gives the same hashes in this browser as in Node", async ({ page }) => {
  const result = await build({
    configFile: false,
    logLevel: "warn",
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL("parity-entry.ts", import.meta.url)),
        formats: ["iife"],
        name: "parity",
      },
    },
  });
  const [output] = Array.isArray(result) ? result : [result];
  if (output === undefined || !("output" in output)) throw new Error("not built");
  await page.addScriptTag({ content: output.output[0].code });
  const count = 50;
  const inBrowser = await page.evaluate(
    (n) => (globalThis as unknown as { parity: { hashes: typeof hashes } }).parity.hashes(n),
    count,
  );
  expect(inBrowser).toHaveLength(2 * count);
  expect(new Set(inBrowser).size).toBeGreaterThan(count);
  expect(inBrowser).toEqual(await hashes(count));
});
