import type { E2eTarget } from "./target";

// Nothing listens on this port, so whatever is sent there fails at once.
const UNREACHABLE = "http://127.0.0.1:9";

// The environment of the web server the suite builds and starts. `next build` and `next start` load
// .env.production, but a variable that is already set, even to "", wins over the file. So every
// variable of .env.example is set here, and a production value never reaches the suite
// (tests/e2e-support.unit.test.ts checks the list).
export function webServerEnv(
  target: Pick<E2eTarget, "baseUrl" | "supabaseUrl" | "anonKey">,
): Record<string, string> {
  const url = new URL(target.baseUrl);
  return {
    PORT: url.port || (url.protocol === "https:" ? "443" : "80"),
    WEB_APP_URL: target.baseUrl,
    NEXT_PUBLIC_SUPABASE_URL: target.supabaseUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: target.anonKey,
    // On, because /privacy shows the choice only with a key; nothing leaves the machine.
    NEXT_PUBLIC_POSTHOG_KEY: "phc_e2e",
    NEXT_PUBLIC_POSTHOG_HOST: UNREACHABLE,
    // No event reaches an agent that runs on this machine: it would pay for a model call.
    INNGEST_DEV: UNREACHABLE,
    INNGEST_EVENT_KEY: "",
    INNGEST_BASE_URL: "",
    BOOKINGS_ENABLED: "false",
    STRIPE_SECRET_KEY: "",
    STRIPE_PRICE_PRO: "",
    STRIPE_WEBHOOK_SECRET: "",
    STRIPE_CONNECT_WEBHOOK_SECRET: "",
    // Playwright merges its own process.env into the server's: the app never sees this key.
    E2E_SUPABASE_SERVICE_ROLE_KEY: "",
  };
}
