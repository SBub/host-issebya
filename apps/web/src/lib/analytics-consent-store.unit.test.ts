import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, ok, type FakeResult } from "@/testing/fake-supabase";

// The stored analytics choice: the profile wins over the cookie, a login brings the two together,
// and no failure ever reaches the page, the login or the logout.

const jar = vi.hoisted(() => ({
  values: new Map<string, string>(),
  broken: false,
}));
vi.mock("next/headers", () => ({
  cookies: async () => {
    if (jar.broken) throw new Error("no cookies here");
    return {
      get: (name: string) => {
        const value = jar.values.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string) => jar.values.set(name, value),
      delete: (name: string) => jar.values.delete(name),
    };
  },
}));

const { clearConsentCookie, loadAnalyticsState, saveProfileConsent, syncConsentAtLogin } =
  await import("@/lib/analytics-consent-store");

const COOKIE = "analytics_consent";
const FAILED: FakeResult = { data: null, error: { code: "XX000", message: "secret detail" } };
const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

function use(profile: FakeResult, user: { id: string } | null = { id: "u1" }, saved = ok(null)) {
  return fakeSupabase((call) => {
    if (call.table === "user_profile") return profile;
    if (call.table === "rpc:set_analytics_consent") return saved;
    throw new Error(`unexpected ${call.table}`);
  }, user);
}

beforeEach(() => {
  jar.values.clear();
  jar.broken = false;
  errorSpy.mockClear();
});

describe("loadAnalyticsState", () => {
  it("uses the cookie for a visitor, without a database read", async () => {
    jar.values.set(COOKIE, "granted");
    const { client, calls } = use(FAILED, null);
    expect(await loadAnalyticsState(client)).toEqual({
      consent: "granted",
      userId: null,
      askable: true,
    });
    expect(calls).toEqual([]);
  });

  it("lets the profile win, and falls back to the cookie", async () => {
    jar.values.set(COOKIE, "granted");
    const denied = use(ok({ analytics_consent: "denied" }));
    expect(await loadAnalyticsState(denied.client)).toEqual({
      consent: "denied",
      userId: "u1",
      askable: true,
    });
    expect(denied.calls[0]?.filters).toEqual([["user_id", "u1"]]);
    expect((await loadAnalyticsState(use(ok(null)).client)).consent).toBe("granted");
  });

  it("asks when nothing is stored, and treats a tampered cookie as no choice", async () => {
    jar.values.set(COOKIE, "whatever");
    expect(await loadAnalyticsState(use(ok(null)).client)).toEqual({
      consent: null,
      userId: "u1",
      askable: true,
    });
  });

  it("stays cookieless and does not ask when the read fails", async () => {
    jar.values.set(COOKIE, "granted");
    expect(await loadAnalyticsState(use(FAILED).client)).toEqual({
      consent: null,
      userId: "u1",
      askable: false,
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("secret detail");
  });
});

describe("saveProfileConsent", () => {
  it("calls the RPC and reports a failure", async () => {
    const good = use(ok(null));
    expect(await saveProfileConsent(good.client, "denied")).toBe(true);
    expect(good.calls[0]?.payload).toEqual({ consent: "denied" });
    expect(await saveProfileConsent(use(ok(null), { id: "u1" }, FAILED).client, "denied")).toBe(
      false,
    );
  });
});

describe("syncConsentAtLogin", () => {
  it("copies the profile's choice over the cookie", async () => {
    jar.values.set(COOKIE, "granted");
    const { client, calls } = use(ok({ analytics_consent: "denied" }));
    await syncConsentAtLogin(client);
    expect(jar.values.get(COOKIE)).toBe("denied");
    expect(calls.map((call) => call.table)).toEqual(["user_profile"]);
  });

  it("saves the choice made before the login", async () => {
    jar.values.set(COOKIE, "granted");
    const { client, calls } = use(ok({ analytics_consent: null }));
    await syncConsentAtLogin(client);
    expect(calls[1]).toMatchObject({
      table: "rpc:set_analytics_consent",
      payload: { consent: "granted" },
    });
  });

  it("does nothing without any choice", async () => {
    const { client, calls } = use(ok(null));
    await syncConsentAtLogin(client);
    expect(calls).toHaveLength(1);
    expect(jar.values.size).toBe(0);
  });

  it("never throws, and changes nothing when the read fails", async () => {
    jar.values.set(COOKIE, "granted");
    const { client, calls } = use(FAILED);
    await expect(syncConsentAtLogin(client)).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(jar.values.get(COOKIE)).toBe("granted");
    jar.broken = true;
    await expect(syncConsentAtLogin(use(ok(null)).client)).resolves.toBeUndefined();
  });
});

describe("clearConsentCookie", () => {
  it("removes the choice and never throws", async () => {
    jar.values.set(COOKIE, "granted");
    await clearConsentCookie();
    expect(jar.values.has(COOKIE)).toBe(false);
    jar.broken = true;
    await expect(clearConsentCookie()).resolves.toBeUndefined();
  });
});
