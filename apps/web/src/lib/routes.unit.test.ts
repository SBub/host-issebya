import { describe, expect, it } from "vitest";
import {
  accountMenuItems,
  hostHomePath,
  inboxPath,
  kbPath,
  loginRedirectFor,
  newKbPath,
  newPropertyPath,
  newUnitPath,
  payoutsPath,
  payoutsRefreshPath,
  payoutsReturnPath,
  planPath,
  planReturnPath,
  propertyPath,
  sessionExpiredPath,
  unitPath,
} from "@/lib/routes";

describe("loginRedirectFor", () => {
  // The expected next value is spelled out unencoded; the encoding is URLSearchParams-compatible.
  it.each([
    ["/dashboard", "", "/dashboard"],
    ["/dashboard/x", "", "/dashboard/x"],
    ["/host/start", "", "/host/start"],
    ["/chats", "", "/chats"],
    ["/dashboard", "?tab=units", "/dashboard?tab=units"],
  ])("sends a visitor without a session on %s%s to login", (pathname, search, next) => {
    const redirect = loginRedirectFor(pathname, search, false);
    expect(redirect).toBe(`/login?next=${encodeURIComponent(next)}`);
    expect(new URL(redirect ?? "", "http://this.site").searchParams.get("next")).toBe(next);
  });

  it.each(["/", "/stay/00000000-0000-0000-0002-00000000000a", "/login", "/dashboardx", "/hostx"])(
    "leaves the public path %s alone",
    (pathname) => {
      expect(loginRedirectFor(pathname, "", false)).toBeNull();
    },
  );

  it.each(["/dashboard", "/host/start", "/chats", "/"])(
    "never redirects a logged-in user on %s",
    (pathname) => {
      expect(loginRedirectFor(pathname, "", true)).toBeNull();
    },
  );
});

describe("hostHomePath", () => {
  it("sends a login without a membership to List your property", () => {
    expect(hostHomePath(0)).toBe("/host/start");
  });

  it("sends a member to the dashboard", () => {
    expect(hostHomePath(1)).toBe("/dashboard");
    expect(hostHomePath(2)).toBe("/dashboard");
  });
});

describe("accountMenuItems", () => {
  it("offers List your property to a login without a membership or chats", () => {
    expect(accountMenuItems({ isMember: false, hasGuest: false })).toEqual([
      { label: "List your property", href: "/host/start" },
    ]);
  });

  it("adds My chats for a guest", () => {
    expect(accountMenuItems({ isMember: false, hasGuest: true })).toEqual([
      { label: "List your property", href: "/host/start" },
      { label: "My chats", href: "/chats" },
    ]);
  });

  it("offers Switch to hosting to a member", () => {
    expect(accountMenuItems({ isMember: true, hasGuest: false })).toEqual([
      { label: "Switch to hosting", href: "/dashboard" },
    ]);
  });

  it("offers both to a member who is also a guest", () => {
    expect(accountMenuItems({ isMember: true, hasGuest: true })).toEqual([
      { label: "Switch to hosting", href: "/dashboard" },
      { label: "My chats", href: "/chats" },
    ]);
  });
});

describe("dashboard content paths", () => {
  const ID = "00000000-0000-0000-0002-00000000000a";

  it("builds every path under /dashboard", () => {
    const paths = [
      newPropertyPath,
      propertyPath(ID),
      newUnitPath(ID),
      newKbPath(ID),
      unitPath(ID),
      kbPath(ID),
      inboxPath,
      planPath,
      planReturnPath("success"),
      planReturnPath("cancelled"),
      payoutsPath,
      payoutsReturnPath,
      payoutsRefreshPath,
    ];
    expect(paths).toEqual([
      "/dashboard/properties/new",
      `/dashboard/properties/${ID}`,
      `/dashboard/properties/${ID}/units/new`,
      `/dashboard/properties/${ID}/kb/new`,
      `/dashboard/units/${ID}`,
      `/dashboard/kb/${ID}`,
      "/dashboard/inbox",
      "/dashboard/plan",
      "/dashboard/plan/return?result=success",
      "/dashboard/plan/return?result=cancelled",
      "/dashboard/payouts",
      "/dashboard/payouts/return",
      "/dashboard/payouts?refresh=1",
    ]);
    for (const path of paths) {
      expect(loginRedirectFor(path, "", false)).not.toBeNull();
    }
  });
});

describe("sessionExpiredPath", () => {
  it("encodes the current path as next", () => {
    const path = sessionExpiredPath("/stay/x?a=1");
    expect(path).toBe(`/auth/session-expired?next=${encodeURIComponent("/stay/x?a=1")}`);
    expect(new URL(path, "http://this.site").searchParams.get("next")).toBe("/stay/x?a=1");
  });

  it.each([null, "//evil.com", "https://evil.com"])("falls back to /dashboard for %s", (raw) => {
    expect(sessionExpiredPath(raw)).toBe("/auth/session-expired?next=%2Fdashboard");
  });
});
