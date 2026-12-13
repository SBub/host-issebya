import path from "node:path";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

// Only these keys reach the tests: a local apps/web/.env.development feeds the integration test,
// CI has none and the test skips.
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
    environment: "node",
    include: ["src/**/*.unit.test.ts", "tests/**/*.integration.test.ts"],
    testTimeout: 30000,
    env,
  },
});
