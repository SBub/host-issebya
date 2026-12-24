import { beforeEach, describe, expect, it, vi } from "vitest";

// The analytics choice at login and logout (issue #270): synced once the code is accepted and before
// the redirect, and cleared after the sign-out.

const { order, auth } = vi.hoisted(() => {
  const order: string[] = [];
  return {
    order,
    auth: {
      verifyOtp: vi.fn(async () => {
        order.push("verify");
        return { error: null as { message: string } | null };
      }),
      signOut: vi.fn(async () => {
        order.push("signOut");
      }),
    },
  };
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth }) }));
vi.mock("@/lib/analytics-consent-store", () => ({
  syncConsentAtLogin: async () => void order.push("sync"),
  clearConsentCookie: async () => void order.push("clear"),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

const { verifyCode } = await import("@/app/login/actions");
const { signOut } = await import("@/app/account/actions");

function login() {
  const formData = new FormData();
  formData.set("email", "a@test.local");
  formData.set("code", "123456");
  formData.set("next", "/chats");
  return verifyCode({ step: "code", email: "a@test.local", next: "/chats" }, formData);
}

beforeEach(() => {
  order.length = 0;
});

describe("the analytics choice at login and logout", () => {
  it("syncs after the code is accepted, then redirects", async () => {
    await expect(login()).rejects.toThrow("REDIRECT:/chats");
    expect(order).toEqual(["verify", "sync"]);
  });

  it("does not sync on a wrong code", async () => {
    auth.verifyOtp.mockResolvedValueOnce({ error: { message: "wrong" } });
    expect((await login()).error).toBe("wrong");
    expect(order).toEqual([]);
  });

  it("clears the cookie at sign-out", async () => {
    await expect(signOut()).rejects.toThrow("REDIRECT:/login");
    expect(order).toEqual(["signOut", "clear"]);
  });
});
