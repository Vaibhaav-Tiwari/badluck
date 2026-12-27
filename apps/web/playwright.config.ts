import { defineConfig } from "@playwright/test";

const port = Number(process.env.PORT ?? 4320);

export default defineConfig({
  testDir: "e2e",
  // One browser at a time: these tests also run on laptops.
  workers: 1,
  timeout: 40_000,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${port}/deep/path/`,
    viewport: { width: 1280, height: 860 },
    reducedMotion: "reduce",
  },
  projects: [
    // Chrome keeps sandboxed pages away from servers on this machine, such as the "attacker" in
    // sandbox.spec.ts. A real one is elsewhere, so this must not be what makes those tests pass.
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        launchOptions: {
          args: ["--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets"],
        },
      },
    },
    { name: "firefox", use: { browserName: "firefox" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    // Served from a subdirectory, because the site has to work in any.
    command: `node e2e/serve.ts ${port}`,
    url: `http://localhost:${port}/deep/path/`,
    reuseExistingServer: false,
  },
});
