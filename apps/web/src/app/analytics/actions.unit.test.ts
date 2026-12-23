import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalyticsConsent } from "@/lib/analytics-consent";
import { fakeSupabase, ok, type FakeCall, type FakeResult } from "@/testing/fake-supabase";

const state = vi.hoisted(() => ({ client: null as unknown }));
const setCookie = vi.hoisted(() => vi.fn());
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: setCookie }) }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { setAnalyticsConsent } = await import("@/app/analytics/actions");

function use(user: { id: string } | null, saved: FakeResult = ok(null)): FakeCall[] {
  const fake = fakeSupabase(() => saved, user);
  state.client = fake.client;
  return fake.calls;
}

beforeEach(() => {
  setCookie.mockClear();
  revalidatePath.mockClear();
});

describe("setAnalyticsConsent", () => {
  it("stores a signed-in user's choice on the profile and in the cookie", async () => {
    const calls = use({ id: "u1" });
    expect(await setAnalyticsConsent("granted")).toEqual({ status: "saved" });
    expect(calls).toMatchObject([
      { table: "rpc:set_analytics_consent", payload: { consent: "granted" } },
    ]);
    expect(setCookie).toHaveBeenCalledWith(
      "analytics_consent",
      "granted",
      expect.objectContaining({ httpOnly: true, path: "/" }),
    );
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("stores a visitor's choice in the cookie only", async () => {
    const calls = use(null);
    expect(await setAnalyticsConsent("denied")).toEqual({ status: "saved" });
    expect(calls).toEqual([]);
    expect(setCookie).toHaveBeenCalledTimes(1);
  });

  it("refuses any other value", async () => {
    const calls = use({ id: "u1" });
    expect(await setAnalyticsConsent("maybe" as AnalyticsConsent)).toEqual({ status: "error" });
    expect(calls).toEqual([]);
    expect(setCookie).not.toHaveBeenCalled();
  });

  it("leaves the cookie alone when the profile was not saved", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    use({ id: "u1" }, { data: null, error: { code: "XX000", message: "boom" } });
    expect(await setAnalyticsConsent("granted")).toEqual({ status: "error" });
    expect(setCookie).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
