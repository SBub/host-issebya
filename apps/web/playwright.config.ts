import { defineConfig, devices } from "@playwright/test";
import { newRunId } from "./e2e/support/namespace";
import { loadPreviewState } from "./e2e/support/preview-access";
import { loadTarget } from "./e2e/support/target";
import { webServerEnv } from "./e2e/support/web-server-env";
import { decideStripeFlows } from "./scripts/e2e-stripe-key";

// End-to-end tests of the built app on a real Supabase. How to run them: app_docs/e2e.md.

const target = await loadTarget();
// Throws on a live key, so no test runs at all.
const stripeFlows = decideStripeFlows(process.env.STRIPE_SECRET_KEY, target.local);
// Workers load this file too: only the first process prints.
if (!stripeFlows.run && process.env.TEST_WORKER_INDEX === undefined) {
  console.log(`[e2e] @stripe flows skipped: ${stripeFlows.reason}`);
}
const storageState = await loadPreviewState(target);
// Workers load this file too and inherit the id of the first process.
process.env.E2E_RUN_ID ||= newRunId();

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  // A remote app answers over the network and may start cold.
  timeout: target.local ? 30_000 : 90_000,
  expect: { timeout: target.local ? 5_000 : 15_000 },
  use: {
    baseURL: target.baseUrl,
    storageState,
    // A trace records request headers and cookies, and the artifacts of a public repository are
    // public. The local stack has nothing to protect.
    trace: target.local ? "retain-on-failure" : "off",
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
