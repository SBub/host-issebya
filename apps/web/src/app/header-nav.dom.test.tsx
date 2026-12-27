import { Theme } from "@radix-ui/themes";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dashboardNavItems } from "@/lib/routes";

// The top bar links: hosting links under /dashboard (Inbox badge, current page marked), travelling
// links elsewhere; Payouts and Plan never in the bar.

let pathname = "/dashboard";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
vi.mock("@/app/dashboard/inbox-badge", () => ({
  InboxBadge: ({ initialCount }: { initialCount: number }) => (
    <span data-testid="badge">{initialCount}</span>
  ),
}));

const { HeaderNav } = await import("@/app/header-nav");

const ALL = dashboardNavItems({ bookingsEnabled: true, isOwner: true, managesPayouts: true });
const inMenu = (href: string) => href.endsWith("/payouts") || href.endsWith("/plan");

function renderNav(analyticsChoice = false) {
  render(
    <Theme>
      <HeaderNav
        email="host@test.local"
        hostItem={{ label: "Switch to hosting", href: "/dashboard" }}
        guestLinks={[
          { label: "Messages", href: "/chats" },
          { label: "Trips", href: "/trips" },
        ]}
        hostLinks={ALL.filter((item) => !inMenu(item.href))}
        hostMenuLinks={ALL.filter((item) => inMenu(item.href))}
        waitingCount={3}
        analyticsChoice={analyticsChoice}
        signOut={async () => {}}
      />
    </Theme>,
  );
}

function linkNames(): string[] {
  return screen.queryAllByRole("link").map((link) => link.textContent ?? "");
}

afterEach(() => {
  cleanup();
  pathname = "/dashboard";
});

describe("HeaderNav", () => {
  it("shows the hosting links under /dashboard, with the inbox badge", () => {
    pathname = "/dashboard/bookings/abc";
    renderNav();
    expect(linkNames()).toEqual(["Dashboard", "Inbox", "Bookings"]);
    expect(screen.getByRole("link", { name: "Bookings" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.getByTestId("badge").textContent).toBe("3");
  });

  it("shows the travelling links elsewhere, without the badge", () => {
    pathname = "/stay/x";
    renderNav();
    expect(linkNames()).toEqual(["Messages", "Trips"]);
    expect(screen.queryByTestId("badge")).toBeNull();
  });

  it("offers the analytics choice in the profile menu only while analytics is on", () => {
    const openMenu = () =>
      fireEvent.keyDown(screen.getByRole("button", { name: "Profile menu" }), { key: "Enter" });
    renderNav(true);
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Analytics choice" }).getAttribute("href")).toBe(
      "/privacy",
    );
    cleanup();
    renderNav(false);
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Analytics choice" })).toBeNull();
  });
});
