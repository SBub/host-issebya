"use client";

import { Flex, Link } from "@radix-ui/themes";
import NextLink from "next/link";
import { usePathname } from "next/navigation";
import { currentDashboardNavHref, inboxPath, type DashboardNavItem } from "@/lib/routes";
import { InboxBadge } from "@/app/dashboard/inbox-badge";

// The dashboard navigation row. The current link comes from usePathname: the layout is not
// re-rendered on client navigation between dashboard pages, so a server-read path would go stale.
export function DashboardNav({
  items,
  openCount,
}: {
  items: DashboardNavItem[];
  openCount: number;
}) {
  const pathname = usePathname();
  const current = currentDashboardNavHref(pathname ?? "", items);

  return (
    <nav aria-label="Dashboard">
      <Flex align="center" gap="4" wrap="wrap" mb="5">
        {items.map((item) => {
          const isCurrent = item.href === current;
          return (
            <Flex align="center" gap="1" key={item.href}>
              <Link
                asChild
                size="2"
                weight={isCurrent ? "bold" : "regular"}
                underline={isCurrent ? "always" : "hover"}
                color={isCurrent ? undefined : "gray"}
                highContrast={isCurrent}
              >
                <NextLink href={item.href} aria-current={isCurrent ? "page" : undefined}>
                  {item.label}
                </NextLink>
              </Link>
              {item.href === inboxPath ? <InboxBadge initialCount={openCount} /> : null}
            </Flex>
          );
        })}
      </Flex>
    </nav>
  );
}
