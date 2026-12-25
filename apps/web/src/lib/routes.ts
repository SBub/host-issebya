// Pure routing decisions shared by the proxy, the pages and the tests: which paths need a login,
// where a host lands, which links the account menu shows.

import { safeNextPath } from "@/lib/safe-next";

const PROTECTED_PREFIXES = ["/dashboard", "/host", "/chats", "/book", "/trips"] as const;

function isProtected(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

// The login URL for a visitor without a session on a protected path, else null.
export function loginRedirectFor(
  pathname: string,
  search: string,
  hasUser: boolean,
): string | null {
  if (hasUser || !isProtected(pathname)) {
    return null;
  }
  return `/login?next=${encodeURIComponent(`${pathname}${search}`)}`;
}

// A login with a membership goes to the dashboard; without one, to "List your property".
export function hostHomePath(memberTenantCount: number): "/dashboard" | "/host/start" {
  return memberTenantCount > 0 ? "/dashboard" : "/host/start";
}

export type AccountMenuItem = { label: string; href: string };

// The account menu links ("Log out" is a form, rendered by the menu itself).
export function accountMenuItems({
  isMember,
  hasGuest,
  bookingsEnabled = false,
}: {
  isMember: boolean;
  hasGuest: boolean;
  bookingsEnabled?: boolean;
}): AccountMenuItem[] {
  const items: AccountMenuItem[] = [
    isMember
      ? { label: "Switch to hosting", href: "/dashboard" }
      : { label: "List your property", href: "/host/start" },
  ];
  if (hasGuest) {
    items.push({ label: "Messages", href: "/chats" });
  }
  if (hasGuest && bookingsEnabled) {
    items.push({ label: "Trips", href: tripsPath });
  }
  return items;
}

// Dashboard content pages, all under /dashboard (protected by the proxy).
export const newPropertyPath = "/dashboard/properties/new";

export function propertyPath(propertyId: string): string {
  return `/dashboard/properties/${propertyId}`;
}

export function newUnitPath(propertyId: string): string {
  return `${propertyPath(propertyId)}/units/new`;
}

export function newKbPath(propertyId: string): string {
  return `${propertyPath(propertyId)}/kb/new`;
}

export function unitPath(unitId: string): string {
  return `/dashboard/units/${unitId}`;
}

// Where a successful create lands. The create action redirects, so the browser learns of the success
// from this parameter only; the page counts it once and removes it (CaptureOnMount).
export const UNIT_CREATED_PARAM = "created";
export const KB_SAVED_PARAM = "kb";

export function unitCreatedPath(unitId: string): string {
  return `${unitPath(unitId)}?${UNIT_CREATED_PARAM}=1`;
}

export function kbSavedPath(propertyId: string): string {
  return `${propertyPath(propertyId)}?${KB_SAVED_PARAM}=saved`;
}

// Every knowledge base entry of the host's properties (issue #279); the monthly email links here.
export const kbListPath = "/dashboard/kb";

export function kbPath(kbId: string): string {
  return `/dashboard/kb/${kbId}`;
}

// The public privacy note, where anyone can change their analytics choice (issue #270).
export const privacyPath = "/privacy";

// The host's two-pane inbox (issues #51 and #298): the list, and one conversation.
export const inboxPath = "/dashboard/inbox";

export function inboxConversationPath(conversationId: string): string {
  return `${inboxPath}/${conversationId}`;
}

// The owner's Plan page (Stripe Billing, issue #60) and the page Checkout returns to.
export const planPath = "/dashboard/plan";

export type PlanReturnResult = "success" | "cancelled";

export function planReturnPath(result: PlanReturnResult): string {
  return `${planPath}/return?result=${result}`;
}

// The owner's Payouts page (Stripe Connect, issue #161), the page Stripe onboarding returns to,
// and the page an expired onboarding link sends the owner back to.
export const payoutsPath = "/dashboard/payouts";
export const payoutsReturnPath = "/dashboard/payouts/return";
export const payoutsRefreshPath = "/dashboard/payouts?refresh=1";

// The guest's booking page of a stay (issue #162), behind the login: the proxy sends a visitor
// without a session to login and back with the whole query.
export function bookPath(
  unitId: string,
  stay: { from: string; to: string; guests: number },
): string {
  const query = new URLSearchParams({ from: stay.from, to: stay.to, guests: String(stay.guests) });
  return `/book/${unitId}?${query.toString()}`;
}

// The host's booking list and the guest's trip list (issue #163), while BOOKINGS_ENABLED is on.
export const bookingsPath = "/dashboard/bookings";
export const tripsPath = "/trips";

// The host's page of one booking: its history, conflicts, cancel and keep (issue #166).
export function bookingPath(bookingId: string): string {
  return `${bookingsPath}/${bookingId}`;
}

// The guest's trip page of one booking, and the page Stripe Checkout returns to.
export function tripPath(bookingId: string): string {
  return `/trips/${bookingId}`;
}

export type TripReturnResult = "success" | "cancelled";

export function tripReturnPath(bookingId: string, result: TripReturnResult): string {
  return `${tripPath(bookingId)}?checkout=${result}`;
}

// The guest's two-pane inbox (issue #253): one conversation, and the list alone (the phone back
// link; /chats without it redirects to the newest conversation).
export function chatPath(conversationId: string): string {
  return `/chats/${conversationId}`;
}

export const chatListPath = "/chats?list=1";

export type DashboardNavItem = { label: string; href: string };

// The dashboard navigation links, in order, each only when the caller may see its page: Bookings
// while BOOKINGS_ENABLED is on, Payouts for a payouts manager, Plan for the owner.
export function dashboardNavItems({
  bookingsEnabled,
  isOwner,
  managesPayouts,
}: {
  bookingsEnabled: boolean;
  isOwner: boolean;
  managesPayouts: boolean;
}): DashboardNavItem[] {
  const items: DashboardNavItem[] = [
    { label: "Dashboard", href: "/dashboard" },
    { label: "Inbox", href: inboxPath },
  ];
  if (bookingsEnabled) {
    items.push({ label: "Bookings", href: bookingsPath });
  }
  if (managesPayouts) {
    items.push({ label: "Payouts", href: payoutsPath });
  }
  if (isOwner) {
    items.push({ label: "Plan", href: planPath });
  }
  return items;
}

// The navigation link of the current page: the longest href equal to the path or a prefix of it
// followed by "/", else null.
export function currentDashboardNavHref(
  pathname: string,
  items: DashboardNavItem[],
): string | null {
  let current: string | null = null;
  for (const { href } of items) {
    const matches = pathname === href || pathname.startsWith(`${href}/`);
    if (matches && (current === null || href.length > current.length)) {
      current = href;
    }
  }
  return current;
}

// The proxy answers this path (no page exists): it signs the session out and redirects to login.
export const SESSION_EXPIRED_PATH = "/auth/session-expired";

// Set by the proxy on every request so server code knows the current path (pathname + search).
export const CURRENT_PATH_HEADER = "x-current-path";

// Where an auth error sends the user: sign out, then login, then back to the (safe) current path.
export function sessionExpiredPath(currentPath: string | null): string {
  return `${SESSION_EXPIRED_PATH}?next=${encodeURIComponent(safeNextPath(currentPath, "/dashboard"))}`;
}
