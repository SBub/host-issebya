import path from "node:path";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

// Tests that need a DOM are named `*.dom.test.tsx` and run in jsdom (the "dom" project); every
// other test runs on node. Only these keys reach the tests. A local apps/web/.env.development may feed the integration test;
// without it the test reads the anon URL and key from `yarn supabase status -o env`, and skips
// when local Supabase is not running. The service role key never reaches the test environment;
// only tests/integration/fixture-tenant.ts reads it at run time from `yarn supabase status -o env`.
const TEST_ENV_KEYS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_MAILPIT_URL",
];

const loaded = loadEnv("development", __dirname, "");
const env = Object.fromEntries(
  Object.entries(loaded).filter(([key]) => TEST_ENV_KEYS.includes(key)),
);

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  test: {
    testTimeout: 30000,
    env,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: [
            "src/**/*.unit.test.ts",
            "src/**/*.unit.test.tsx",
            "scripts/**/*.unit.test.ts",
            "tests/**/*.unit.test.ts",
            "tests/**/*.integration.test.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["src/**/*.dom.test.tsx"],
          setupFiles: ["./src/testing/dom-setup.ts"],
        },
      },
    ],
  },
});
