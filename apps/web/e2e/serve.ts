// A plain static file server for `dist`, without any help a static host would not give.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";

const root = new URL("../dist/", import.meta.url).pathname;
const prefix = "/deep/path/";
const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
};

createServer(async (request, response) => {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  const name = path.startsWith(prefix) ? path.slice(prefix.length) || "index.html" : "";
  try {
    if (name === "" || normalize(name).startsWith("..")) throw new Error("outside");
    const body = await readFile(join(root, name));
    response.writeHead(200, { "Content-Type": types[extname(name)] ?? "text/plain" }).end(body);
  } catch {
    response.writeHead(404).end("not found");
  }
}).listen(Number(process.argv[2]));
