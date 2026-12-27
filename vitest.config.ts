import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "examples/*.test.ts"],
    maxWorkers: 3,
    // Only there to end what hangs. The default of 5 s is too short for a busy machine.
    testTimeout: 60_000,
  },
});
