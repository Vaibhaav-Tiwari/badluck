import { defineConfig } from "@playwright/test";

const port = 4320;

export default defineConfig({
  testDir: "e2e",
  // One browser at a time: these tests also run on laptops.
  workers: 1,
  timeout: 40_000,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${port}/deep/path/`,
    browserName: "chromium",
    viewport: { width: 1280, height: 860 },
    reducedMotion: "reduce",
  },
  webServer: {
    // Served from a subdirectory, because the site has to work in any.
    command: `node e2e/serve.ts ${port}`,
    url: `http://localhost:${port}/deep/path/`,
    reuseExistingServer: false,
  },
});
