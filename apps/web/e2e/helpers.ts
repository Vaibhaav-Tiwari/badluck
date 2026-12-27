import { readFileSync } from "node:fs";
import { exhibits } from "@badluck/museum";
import { type BrowserContext, expect, type Page } from "@playwright/test";
import type { Trace } from "badluck";
import { encodeShare } from "../src/model/share.ts";

export const wal = exhibits.find((e) => e.slug === "wal-ack-before-fsync")!;
export const walSource = (name: string) =>
  readFileSync(
    new URL(`../../../packages/museum/src/exhibits/${wal.slug}/${name}`, import.meta.url),
    "utf8",
  );

export const debuggerOf = (page: Page) => page.locator(".debugger");

export async function openExhibit(page: Page): Promise<void> {
  await page.goto(`./#/museum/${wal.slug}`);
  await expect(debuggerOf(page)).toBeVisible();
}

/** A link that brings its own version of the broken program. */
export async function linkWith(code: string): Promise<string> {
  const { slug, plan } = wal;
  const files = { "broken.ts": code };
  return `./#/share/${await encodeShare({ exhibit: slug, variant: "broken", plan, files })}`;
}

export const dropFile = (page: Page, name: string, trace: Trace | string) =>
  page.setInputFiles("input[type=file]", {
    name,
    mimeType: "application/json",
    buffer: Buffer.from(typeof trace === "string" ? trace : JSON.stringify(trace)),
  });

/** Things a page should never do, whatever a test is about. */
export function watchForErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

/** Allows a test to look at the clipboard. Only Chromium lets it; the others return `false`. */
export async function clipboardOf(context: BrowserContext): Promise<boolean> {
  if (context.browser()?.browserType().name() !== "chromium") return false;
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  return true;
}
