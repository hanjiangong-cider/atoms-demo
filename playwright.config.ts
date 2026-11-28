import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: {
    timeout: 45_000,
  },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    video: process.env.PLAYWRIGHT_VIDEO === "on" ? "on" : "off",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        channel: process.env.PLAYWRIGHT_USE_BUNDLED_CHROMIUM ? undefined : "chrome",
      },
    },
  ],
  webServer: [
    {
      command: "node tests/helpers/fixture-model-server.mjs 4123",
      url: "http://127.0.0.1:4123/health",
      reuseExistingServer: !process.env.CI,
      timeout: 15_000,
    },
    {
      command:
        "MODEL_BASE_URL=http://127.0.0.1:4123/v1 MODEL_API_KEY=fixture-ci-key MODEL_ID=fixture-model npx next start -p 3100 -H 127.0.0.1",
      url: "http://127.0.0.1:3100",
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
