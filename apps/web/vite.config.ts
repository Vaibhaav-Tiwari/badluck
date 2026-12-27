import { fileURLToPath } from "node:url";
import { build, defineConfig, type Plugin } from "vite";

const HARNESS = "virtual:harness";
const DEV_PATH = "/@harness.js";

/**
 * The code that runs in the sandboxed worker must be one classic script without imports: the
 * sandbox has no origin, so it could not load any. This bundles it separately.
 */
function harness(): Plugin {
  let serving = false;
  let reference = "";
  return {
    name: "badluck-harness",
    configResolved(config) {
      serving = config.command === "serve";
    },
    async buildStart() {
      if (serving) return;
      const source = await bundleHarness();
      reference = this.emitFile({ type: "asset", name: "harness.js", source });
    },
    resolveId: (id) => (id === HARNESS ? `\0${HARNESS}` : undefined),
    load(id) {
      if (id !== `\0${HARNESS}`) return;
      if (serving) return `export default ${JSON.stringify(DEV_PATH)};`;
      return `export default import.meta.ROLLUP_FILE_URL_${reference};`;
    },
    configureServer(server) {
      server.middlewares.use(DEV_PATH, (_request, response, next) => {
        bundleHarness().then((code) => {
          response.setHeader("Content-Type", "text/javascript");
          response.end(code);
        }, next);
      });
    },
  };
}

async function bundleHarness(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: "warn",
    publicDir: false,
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL("src/engine/harness.ts", import.meta.url)),
        formats: ["iife"],
        name: "harness",
      },
    },
  });
  const [output] = Array.isArray(result) ? result : [result];
  if (output === undefined || !("output" in output)) throw new Error("the harness was not built");
  return output.output[0].code;
}

/** Scripts, styles, fonts and requests from here only. Development needs more, so not there. */
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  // CodeMirror and measured positions set styles from script.
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function contentSecurityPolicy(): Plugin {
  return {
    name: "badluck-csp",
    apply: "build",
    transformIndexHtml: () => [
      {
        tag: "meta",
        attrs: { "http-equiv": "Content-Security-Policy", content: POLICY },
        injectTo: "head-prepend",
      },
    ],
  };
}

export default defineConfig({
  // Relative, so that the site works in any directory of any host.
  base: "./",
  plugins: [harness(), contentSecurityPolicy()],
  build: { target: "es2023", modulePreload: { polyfill: false } },
});
