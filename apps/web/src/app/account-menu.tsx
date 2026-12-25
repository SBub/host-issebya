import { Button, Flex, Link } from "@radix-ui/themes";
import NextLink from "next/link";
import { bookingsEnabled, posthogConfig } from "@/lib/env";
import { loadMemberships } from "@/lib/host-content";
import { countWaitingConversations } from "@/lib/open-questions-subscription";
import { canManageBilling, canManagePayouts } from "@/lib/permissions";
import { hasGuestProfile, isMember } from "@/lib/profiles";
import { accountMenuItems, dashboardNavItems, payoutsPath, planPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "@/app/account/actions";
import { HeaderNav } from "@/app/header-nav";

// One login, two profiles: Messages and Trips as links, then the avatar whose menu shows who is
// signed in, switches to hosting (or lists a property) and logs out. Nothing without a session.
export async function AccountMenu() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  // Logged out: only the way in. A logged-in user never sees Log in.
  if (!user) {
    return (
      <nav aria-label="Account">
        <Flex align="center" gap="4" justify="end">
          <Link asChild size="2" weight="medium" highContrast>
            <NextLink href="/host/start">List your property</NextLink>
          </Link>
          <Button asChild size="2">
            <NextLink href="/login">Log in</NextLink>
          </Button>
        </Flex>
      </nav>
    );
  }

  const [member, guest] = await Promise.all([
    isMember(supabase, user.id),
    hasGuestProfile(supabase, user.id),
  ]);
  const items = accountMenuItems({
    isMember: member,
    hasGuest: guest,
    bookingsEnabled: bookingsEnabled(),
  });

  // The first item is always the hosting one ("Switch to hosting" or "List your property").
  const [hostItem, ...guestLinks] = items;

  // A host also gets the hosting links. Payouts and Plan live in the profile menu, the rest in the
  // top bar; each only for the roles that may open it.
  let hostLinks: { label: string; href: string }[] = [];
  let hostMenuLinks: { label: string; href: string }[] = [];
  let waitingCount = 0;
  if (member) {
    const [memberships, waiting] = await Promise.all([
      loadMemberships(supabase, user.id),
      countWaitingConversations(supabase),
    ]);
    const all = dashboardNavItems({
      bookingsEnabled: bookingsEnabled(),
      isOwner: memberships.some((membership) => canManageBilling(membership.role)),
      managesPayouts: memberships.some((membership) => canManagePayouts(membership.role)),
    });
    const inMenu = (href: string) => href === payoutsPath || href === planPath;
    hostLinks = all.filter((item) => !inMenu(item.href));
    hostMenuLinks = all.filter((item) => inMenu(item.href));
    waitingCount = waiting ?? 0;
  }

  return (
    <nav aria-label="Account">
      <HeaderNav
        email={user.email ?? ""}
        hostItem={hostItem}
        guestLinks={guestLinks}
        hostLinks={hostLinks}
        hostMenuLinks={hostMenuLinks}
        waitingCount={waitingCount}
        analyticsChoice={posthogConfig() !== null}
        signOut={signOut}
      />
    </nav>
  );
}
