import path from "node:path";
import { defineConfig } from "vitest/config";

// Same "@/*" -> "./src/*" alias fix as every other app's vitest.config.ts in
// this monorepo (works around a Turbopack bug resolving relative imports to
// newly-added sibling files).
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  test: {
    // Same limit as apps/web: parallel test runs load the machine enough to pass the 5 s default.
    testTimeout: 30000,
    // Dummy values: tests never reach a real project through them. Integration tests read the
    // local stack's own URL and keys.
    env: {
      SUPABASE_URL: "http://localhost:54331",
      SUPABASE_ANON_KEY: "test-anon-key",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    },
  },
});
