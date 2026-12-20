import { screen } from "@testing-library/dom";
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dashboardNavItems } from "@/lib/routes";

// The dashboard navigation row (issue #244): the links in order, the current one marked with
// aria-current="page" (nested pages mark their section), and the badge right after Inbox.

let pathname = "/dashboard";

vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
vi.mock("@/app/dashboard/inbox-badge", () => ({
  InboxBadge: ({ initialCount }: { initialCount: number }) => (
    <span data-testid="badge">{initialCount}</span>
  ),
}));

const { DashboardNav } = await import("@/app/dashboard/dashboard-nav");

afterEach(() => {
  cleanup();
  pathname = "/dashboard";
});

const ALL = dashboardNavItems({ bookingsEnabled: true, isOwner: true, managesPayouts: true });

function renderNav() {
  render(<DashboardNav items={ALL} openCount={3} />);
  return within(screen.getByRole("navigation", { name: "Dashboard" }));
}

function currentLinks(nav: ReturnType<typeof renderNav>): string[] {
  return nav
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent ?? "");
}

describe("DashboardNav", () => {
  it("renders the links in order with their hrefs", () => {
    const nav = renderNav();
    expect(
      nav.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Dashboard", "/dashboard"],
      ["Inbox", "/dashboard/inbox"],
      ["Bookings", "/dashboard/bookings"],
      ["Payouts", "/dashboard/payouts"],
      ["Plan", "/dashboard/plan"],
    ]);
  });

  it("marks only Dashboard on /dashboard", () => {
    expect(currentLinks(renderNav())).toEqual(["Dashboard"]);
  });

  it("marks only Bookings on a booking page", () => {
    pathname = "/dashboard/bookings/00000000-0000-0000-0000-000000000001";
    expect(currentLinks(renderNav())).toEqual(["Bookings"]);
  });

  it("puts the badge right after the Inbox link", () => {
    const nav = renderNav();
    const inbox = nav.getByRole("link", { name: "Inbox" });
    const badge = nav.getByTestId("badge");
    expect(badge.textContent).toBe("3");
    expect(inbox.nextElementSibling).toBe(badge);
  });
});
