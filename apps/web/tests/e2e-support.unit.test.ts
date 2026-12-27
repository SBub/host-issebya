import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { namesFor, newRunId } from "../e2e/support/namespace";
import { needsLocalStatus, resolveTarget } from "../e2e/support/target";
import { webServerEnv } from "../e2e/support/web-server-env";
import { isE2eEmail } from "../scripts/e2e-cleanup-core";

const STATUS = {
  API_URL: "http://127.0.0.1:54531",
  ANON_KEY: "local-anon",
  SERVICE_ROLE_KEY: "local-service",
};
const HOSTED = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "hosted-anon",
  E2E_SUPABASE_SERVICE_ROLE_KEY: "hosted-service",
};

describe("resolveTarget", () => {
  it("defaults to localhost:3000 on the local stack", () => {
    expect(resolveTarget({}, STATUS)).toEqual({
      baseUrl: "http://localhost:3000",
      local: true,
      supabaseUrl: STATUS.API_URL,
      anonKey: STATUS.ANON_KEY,
      serviceRoleKey: STATUS.SERVICE_ROLE_KEY,
    });
  });

  it("keeps the values of the environment and fills in only the missing key", () => {
    const env = {
      E2E_BASE_URL: "http://localhost:9209/some/path",
      NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54531",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "env-anon",
    };
    expect(resolveTarget(env, STATUS)).toEqual({
      baseUrl: "http://localhost:9209",
      local: true,
      supabaseUrl: "http://localhost:54531",
      anonKey: "env-anon",
      serviceRoleKey: STATUS.SERVICE_ROLE_KEY,
    });
  });

  it("says how to start the stack when it is down", () => {
    expect(() => resolveTarget({}, null)).toThrow("yarn supabase start");
  });

  it("refuses to mix a local app with a hosted Supabase, or the reverse", () => {
    expect(() => resolveTarget(HOSTED, null)).toThrow("refusing to mix");
    expect(() =>
      resolveTarget(
        {
          ...HOSTED,
          E2E_BASE_URL: "https://staging.example.com",
          NEXT_PUBLIC_SUPABASE_URL: STATUS.API_URL,
        },
        null,
      ),
    ).toThrow("refusing to mix");
  });

  it("never falls back to the local stack for a remote app", () => {
    const env = { E2E_BASE_URL: "https://staging.example.com" };
    expect(needsLocalStatus(env)).toBe(false);
    expect(() => resolveTarget(env, STATUS)).toThrow("set NEXT_PUBLIC_SUPABASE_URL");
    expect(resolveTarget({ ...env, ...HOSTED }, null).local).toBe(false);
  });

  it("refuses a base URL that is not a web address", () => {
    expect(() => resolveTarget({ E2E_BASE_URL: "localhost" }, STATUS)).toThrow("not a URL");
    expect(() => resolveTarget({ E2E_BASE_URL: "file:///tmp" }, STATUS)).toThrow("http://");
  });
});

describe("namespace", () => {
  it("makes run ids of lowercase letters and digits that differ", () => {
    const ids = Array.from({ length: 20 }, () => newRunId());
    expect(ids.every((id) => /^[a-z0-9]+$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBeGreaterThan(1);
  });

  it("starts every name with the prefix and the run id", () => {
    expect(namesFor("run1", "message", 0)).toEqual({
      hostEmail: "delivered+e2e-run1-message-host@resend.dev",
      guestEmail: "delivered+e2e-run1-message-guest@resend.dev",
      tenant: "e2e-run1-message-tenant",
      property: "e2e-run1-message-property",
      unit: "e2e-run1-message-unit",
    });
  });

  it("gives a retry names of its own", () => {
    expect(namesFor("run1", "message", 1).hostEmail).toBe(
      "delivered+e2e-run1-message-r1-host@resend.dev",
    );
  });

  it("keeps the part before the @ within the 64 characters mail allows", () => {
    // "message" and "content" are the longest scopes of the specs, "guest" the longest role.
    const { guestEmail } = namesFor(newRunId(), "message", 1);
    expect(guestEmail.split("@")[0]?.length).toBeLessThanOrEqual(64);
  });

  it("recognises only its own addresses", () => {
    expect(isE2eEmail(namesFor("run1", "message", 0).hostEmail)).toBe(true);
    for (const email of [
      "delivered@resend.dev",
      "delivered+not-e2e-run1@resend.dev",
      "delivered+e2e-run1-host@example.com",
      "e2e-run1-host@resend.dev",
      "bounced+e2e-run1-host@resend.dev",
    ]) {
      expect(isE2eEmail(email), email).toBe(false);
    }
  });

  it.each(["", "Run1", "run-1", "run%"])("refuses the run id %j", (runId) => {
    expect(() => namesFor(runId, "message", 0)).toThrow("E2E_RUN_ID");
  });
});

describe("webServerEnv", () => {
  const env = webServerEnv({
    baseUrl: "http://localhost:9209",
    supabaseUrl: STATUS.API_URL,
    anonKey: STATUS.ANON_KEY,
  });

  it("sets every variable of .env.example, so .env.production supplies none", () => {
    const example = readFileSync(path.join(__dirname, "../.env.example"), "utf8");
    const names = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]);
    expect(names).toContain("STRIPE_SECRET_KEY");
    expect(names.filter((name) => !(String(name) in env))).toEqual([]);
  });

  it("serves the base URL's port and hides the service role key and Stripe", () => {
    expect(env.PORT).toBe("9209");
    expect(env.E2E_SUPABASE_SERVICE_ROLE_KEY).toBe("");
    expect(env.STRIPE_SECRET_KEY).toBe("");
  });
});
