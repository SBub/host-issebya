"use client";

import { Flex, Link } from "@radix-ui/themes";
import NextLink from "next/link";
import { usePathname } from "next/navigation";
import {
  currentDashboardNavHref,
  inboxPath,
  type AccountMenuItem,
  type DashboardNavItem,
} from "@/lib/routes";
import { InboxBadge } from "@/app/dashboard/inbox-badge";
import { ProfileMenu } from "@/app/profile-menu";

// The links in the top bar. Under /dashboard the user is hosting: Dashboard, Inbox (with the live
// badge of waiting conversations) and Bookings, with Payouts and Plan in the profile menu. Anywhere
// else the user is travelling: Messages and Trips. The path comes from usePathname because the root
// layout is not re-rendered on client navigation, so a server-read path would go stale.
export function HeaderNav({
  email,
  hostItem,
  guestLinks,
  hostLinks,
  hostMenuLinks,
  waitingCount,
  analyticsChoice,
  signOut,
}: {
  email: string;
  hostItem: AccountMenuItem;
  guestLinks: AccountMenuItem[];
  hostLinks: DashboardNavItem[];
  hostMenuLinks: DashboardNavItem[];
  waitingCount: number;
  // Whether analytics is on, so there is a choice to change.
  analyticsChoice: boolean;
  signOut: () => Promise<void>;
}) {
  const pathname = usePathname() ?? "";
  const hosting =
    hostLinks.length > 0 && (pathname === "/dashboard" || pathname.startsWith("/dashboard/"));
  const links = hosting ? hostLinks : guestLinks;
  const current = currentDashboardNavHref(pathname, [...links, ...hostMenuLinks]);

  return (
    <Flex align="center" gap="4" justify="end">
      {links.map((item) => {
        const isCurrent = item.href === current;
        return (
          <Flex align="center" gap="1" key={item.href}>
            <Link
              asChild
              size="2"
              weight={isCurrent ? "bold" : "medium"}
              underline={isCurrent ? "always" : "hover"}
              highContrast
            >
              <NextLink href={item.href} aria-current={isCurrent ? "page" : undefined}>
                {item.label}
              </NextLink>
            </Link>
            {hosting && item.href === inboxPath ? <InboxBadge initialCount={waitingCount} /> : null}
          </Flex>
        );
      })}
      <ProfileMenu
        email={email}
        menuLinks={hosting ? hostMenuLinks : []}
        switchItem={hosting ? { label: "Switch to travelling", href: "/" } : hostItem}
        analyticsChoice={analyticsChoice}
        signOut={signOut}
      />
    </Flex>
  );
}
