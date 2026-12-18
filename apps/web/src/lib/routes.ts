// Pure routing decisions shared by the proxy, the pages and the tests: which paths need a login,
// where a host lands, which links the account menu shows.

import { safeNextPath } from "@/lib/safe-next";

const PROTECTED_PREFIXES = ["/dashboard", "/host", "/chats"] as const;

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
}: {
  isMember: boolean;
  hasGuest: boolean;
}): AccountMenuItem[] {
  const items: AccountMenuItem[] = [
    isMember
      ? { label: "Switch to hosting", href: "/dashboard" }
      : { label: "List your property", href: "/host/start" },
  ];
  if (hasGuest) {
    items.push({ label: "My chats", href: "/chats" });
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

export function kbPath(kbId: string): string {
  return `/dashboard/kb/${kbId}`;
}

// The host inbox of questions the agent could not answer (issue #51).
export const inboxPath = "/dashboard/inbox";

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

// The proxy answers this path (no page exists): it signs the session out and redirects to login.
export const SESSION_EXPIRED_PATH = "/auth/session-expired";

// Set by the proxy on every request so server code knows the current path (pathname + search).
export const CURRENT_PATH_HEADER = "x-current-path";

// Where an auth error sends the user: sign out, then login, then back to the (safe) current path.
export function sessionExpiredPath(currentPath: string | null): string {
  return `${SESSION_EXPIRED_PATH}?next=${encodeURIComponent(safeNextPath(currentPath, "/dashboard"))}`;
}
