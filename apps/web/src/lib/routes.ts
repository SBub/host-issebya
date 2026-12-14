// Pure routing decisions shared by the proxy, the pages and the tests: which paths need a login,
// where a host lands, which links the account menu shows.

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
