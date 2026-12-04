import { defineConfig, devices } from "@playwright/test";

const e2ePort = process.env.E2E_PORT || "3000";
const e2eBaseUrl = `http://127.0.0.1:${e2ePort}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1, // Reliable single worker for Next.js static / SSR test server
  reporter: "list",
  use: {
    baseURL: e2eBaseUrl,
    trace: "on-first-retry",
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command:
      e2ePort === "3000"
        ? "pnpm run start"
        : `pnpm exec next start -p ${e2ePort} -H 127.0.0.1`,
    url: e2eBaseUrl,
    reuseExistingServer: !process.env.CI && !process.env.E2E_PORT,
    timeout: 120000,
    env: {
      PORT: e2ePort,
      HOSTNAME: "127.0.0.1",
    },
  },
});
