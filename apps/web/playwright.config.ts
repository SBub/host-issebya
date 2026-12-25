import { defineConfig, devices } from "@playwright/test";
import { newRunId } from "./e2e/support/namespace";
import { loadTarget } from "./e2e/support/target";
import { webServerEnv } from "./e2e/support/web-server-env";

// End-to-end tests of the built app on a real Supabase. How to run them: app_docs/e2e.md.

const target = await loadTarget();
// Workers load this file too and inherit the id of the first process.
process.env.E2E_RUN_ID ||= newRunId();

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: target.baseUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // A production build on the port of the base URL. Never an existing server: it may be another app.
  webServer: target.local
    ? {
        command: "yarn build && yarn start",
        url: target.baseUrl,
        reuseExistingServer: false,
        timeout: 300_000,
        stdout: "pipe",
        env: webServerEnv(target),
      }
    : undefined,
});
