import { describe, expect, it } from "vitest";
import {
  accountMenuItems,
  bookingsPath,
  bookPath,
  chatListPath,
  chatPath,
  currentDashboardNavHref,
  dashboardNavItems,
  hostHomePath,
  inboxConversationPath,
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
  tripPath,
  tripsPath,
  tripReturnPath,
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
    [
      "/book/00000000-0000-0000-0002-00000000000a",
      "?from=2027-01-05&to=2027-01-08&guests=2",
      "/book/00000000-0000-0000-0002-00000000000a?from=2027-01-05&to=2027-01-08&guests=2",
    ],
    [
      "/trips/00000000-0000-0000-000b-0000000000a1",
      "",
      "/trips/00000000-0000-0000-000b-0000000000a1",
    ],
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

  it("adds Messages for a guest", () => {
    expect(accountMenuItems({ isMember: false, hasGuest: true })).toEqual([
      { label: "List your property", href: "/host/start" },
      { label: "Messages", href: "/chats" },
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
      { label: "Messages", href: "/chats" },
    ]);
  });

  it("adds Trips for a guest only while bookings are on", () => {
    expect(accountMenuItems({ isMember: false, hasGuest: true, bookingsEnabled: true })).toEqual([
      { label: "List your property", href: "/host/start" },
      { label: "Messages", href: "/chats" },
      { label: "Trips", href: "/trips" },
    ]);
    expect(accountMenuItems({ isMember: false, hasGuest: true, bookingsEnabled: false })).toEqual([
      { label: "List your property", href: "/host/start" },
      { label: "Messages", href: "/chats" },
    ]);
    expect(accountMenuItems({ isMember: true, hasGuest: false, bookingsEnabled: true })).toEqual([
      { label: "Switch to hosting", href: "/dashboard" },
    ]);
  });
});

describe("dashboard content paths", () => {
  const ID = "00000000-0000-0000-0002-00000000000a";

  it("puts the host booking list under /dashboard and the trips list under /trips", () => {
    expect(bookingsPath).toBe("/dashboard/bookings");
    expect(tripsPath).toBe("/trips");
  });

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

describe("booking paths", () => {
  const UNIT = "00000000-0000-0000-0002-00000000000a";
  const BOOKING = "00000000-0000-0000-000b-0000000000a1";

  it("builds the booking page, trip page and Checkout return paths, all behind the login", () => {
    const paths = [
      bookPath(UNIT, { from: "2027-01-05", to: "2027-01-08", guests: 2 }),
      tripPath(BOOKING),
      tripReturnPath(BOOKING, "success"),
      tripReturnPath(BOOKING, "cancelled"),
    ];
    expect(paths).toEqual([
      `/book/${UNIT}?from=2027-01-05&to=2027-01-08&guests=2`,
      `/trips/${BOOKING}`,
      `/trips/${BOOKING}?checkout=success`,
      `/trips/${BOOKING}?checkout=cancelled`,
    ]);
    for (const path of paths) {
      expect(loginRedirectFor(path.split("?")[0] ?? "", "", false)).not.toBeNull();
    }
  });

  it("leaves /bookings and /tripsx public", () => {
    expect(loginRedirectFor("/bookings", "", false)).toBeNull();
    expect(loginRedirectFor("/tripsx", "", false)).toBeNull();
  });
});

describe("chat paths", () => {
  it("builds the conversation path and the list-only path", () => {
    expect(chatPath("c1")).toBe("/chats/c1");
    expect(chatListPath).toBe("/chats?list=1");
    expect(loginRedirectFor("/chats/c1", "", false)).toBe(
      `/login?next=${encodeURIComponent("/chats/c1")}`,
    );
  });
});

describe("inboxConversationPath", () => {
  it("sits under the inbox: behind the login, with Inbox marked in the navigation", () => {
    const path = inboxConversationPath("c1");
    expect(path).toBe("/dashboard/inbox/c1");
    expect(loginRedirectFor(path, "", false)).toBe(`/login?next=${encodeURIComponent(path)}`);
    const items = dashboardNavItems({
      bookingsEnabled: false,
      isOwner: false,
      managesPayouts: false,
    });
    expect(currentDashboardNavHref(path, items)).toBe(inboxPath);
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

describe("dashboardNavItems", () => {
  const off = { bookingsEnabled: false, isOwner: false, managesPayouts: false };

  it("shows Dashboard and Inbox with every flag off", () => {
    expect(dashboardNavItems(off)).toEqual([
      { label: "Dashboard", href: "/dashboard" },
      { label: "Inbox", href: inboxPath },
    ]);
  });

  it("adds each item for its own flag", () => {
    expect(dashboardNavItems({ ...off, bookingsEnabled: true }).map((i) => i.label)).toEqual([
      "Dashboard",
      "Inbox",
      "Bookings",
    ]);
    expect(dashboardNavItems({ ...off, managesPayouts: true }).map((i) => i.label)).toEqual([
      "Dashboard",
      "Inbox",
      "Payouts",
    ]);
    expect(dashboardNavItems({ ...off, isOwner: true }).map((i) => i.label)).toEqual([
      "Dashboard",
      "Inbox",
      "Plan",
    ]);
  });

  it("orders Dashboard, Inbox, Bookings, Payouts, Plan with every flag on", () => {
    expect(
      dashboardNavItems({ bookingsEnabled: true, isOwner: true, managesPayouts: true }),
    ).toEqual([
      { label: "Dashboard", href: "/dashboard" },
      { label: "Inbox", href: inboxPath },
      { label: "Bookings", href: bookingsPath },
      { label: "Payouts", href: payoutsPath },
      { label: "Plan", href: planPath },
    ]);
  });
});

describe("currentDashboardNavHref", () => {
  const all = dashboardNavItems({ bookingsEnabled: true, isOwner: true, managesPayouts: true });
  const id = "00000000-0000-0000-0000-000000000001";

  it("marks the item equal to the path", () => {
    expect(currentDashboardNavHref("/dashboard", all)).toBe("/dashboard");
    expect(currentDashboardNavHref("/dashboard/inbox", all)).toBe(inboxPath);
  });

  it("marks the longest prefix item on nested pages", () => {
    expect(currentDashboardNavHref(`/dashboard/bookings/${id}`, all)).toBe(bookingsPath);
    expect(currentDashboardNavHref("/dashboard/plan/return", all)).toBe(planPath);
    expect(currentDashboardNavHref("/dashboard/properties/new", all)).toBe("/dashboard");
    expect(currentDashboardNavHref(`/dashboard/units/${id}`, all)).toBe("/dashboard");
  });

  it("needs a slash after a prefix", () => {
    expect(currentDashboardNavHref("/dashboard/inboxes", all)).toBe("/dashboard");
  });

  it("gives null outside the dashboard", () => {
    expect(currentDashboardNavHref("/chats", all)).toBeNull();
  });

  it("never marks an item that is not shown", () => {
    const withoutBookings = dashboardNavItems({
      bookingsEnabled: false,
      isOwner: false,
      managesPayouts: false,
    });
    expect(currentDashboardNavHref(`/dashboard/bookings/${id}`, withoutBookings)).toBe(
      "/dashboard",
    );
  });
});
