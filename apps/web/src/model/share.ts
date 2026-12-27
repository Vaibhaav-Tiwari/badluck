import type { Plan } from "badluck";
import { BadInput, parseJson, parsePlan } from "./parse.ts";

/** What a link carries. Enough to run it again; never a result. */
export interface Shared {
  exhibit: string;
  variant: "broken" | "fixed";
  plan: Plan;
  /** Edited files only, by name within the exhibit, or by path if it is shared. Empty: the museum's own code. */
  files: Record<string, string>;
}

/** Characters in a link, and bytes after unpacking. A tiny link can unpack to gigabytes. */
export const LINK_LIMITS = { encoded: 200_000, decoded: 1_000_000 };

export async function encodeShare(shared: Shared): Promise<string> {
  const { exhibit, variant, plan, files } = shared;
  const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, exhibit, variant, plan, files }));
  if (bytes.length > LINK_LIMITS.decoded) throw new BadInput("this is too much for a link");
  const text = toBase64Url(await collect(pipe(bytes, new CompressionStream("deflate-raw"))));
  if (text.length > LINK_LIMITS.encoded) throw new BadInput("this is too much for a link");
  return text;
}

export async function decodeShare(text: string): Promise<Shared> {
  if (text.length > LINK_LIMITS.encoded) throw new BadInput("the link is too long");
  const packed = fromBase64Url(text);
  let bytes: Uint8Array;
  try {
    bytes = await collect(
      pipe(packed, new DecompressionStream("deflate-raw")),
      LINK_LIMITS.decoded,
    );
  } catch (error) {
    if (error instanceof BadInput) throw error;
    throw new BadInput("the link is damaged; part of it may be missing");
  }
  const value = parseJson(new TextDecoder().decode(bytes)) as Record<string, unknown> | null;
  if (typeof value !== "object" || value === null || value.v !== 1) {
    throw new BadInput("the link was made by another version");
  }
  const { exhibit, variant, files } = value;
  if (typeof exhibit !== "string" || !/^[a-z0-9-]{1,80}$/.test(exhibit)) {
    throw new BadInput("the link does not name an exhibit");
  }
  if (variant !== "broken" && variant !== "fixed") {
    throw new BadInput("the link does not say which version it is about");
  }
  if (typeof files !== "object" || files === null || Array.isArray(files)) {
    throw new BadInput("the link's code is malformed");
  }
  const checked: Record<string, string> = {};
  for (const [name, code] of Object.entries(files)) {
    if (!/^([a-z0-9-]{1,40}\/){0,3}[a-z0-9-]{1,40}\.ts$/.test(name) || typeof code !== "string") {
      throw new BadInput("the link's code is malformed");
    }
    checked[name] = code;
  }
  return { exhibit, variant, plan: parsePlan(value.plan), files: checked };
}

function pipe(bytes: Uint8Array, through: CompressionStream | DecompressionStream) {
  return new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(through);
}

/** Reads a stream to the end, giving up as soon as it exceeds the limit. */
async function collect(
  stream: ReadableStream<Uint8Array>,
  limit = Number.POSITIVE_INFINITY,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      reader.cancel().catch(() => {});
      throw new BadInput("the link unpacks to more than it should");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

function toBase64Url(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[\w-]+$/.test(text)) throw new BadInput("the link is damaged");
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    throw new BadInput("the link is damaged");
  }
}
