import { defineConfig } from "@playwright/test"

/** Performance checks: one worker so timings aren't fighting each other. `pnpm perf`. */
export default defineConfig({
  testDir: "perf",
  globalSetup: "./e2e/global-setup.ts",
  workers: 1,
  fullyParallel: false,
  reporter: "list",
  timeout: 120_000,
  use: { browserName: "chromium", trace: "off" }
})
