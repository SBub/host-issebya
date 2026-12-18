import Link from "next/link";
import type { ReactNode } from "react";
import { bookingsEnabled } from "@/lib/env";
import { loadMemberships } from "@/lib/host-content";
import { canManageBilling, canManagePayouts } from "@/lib/permissions";
import { loadMemberTenants } from "@/lib/profiles";
import { bookingsPath, inboxPath, payoutsPath, planPath } from "@/lib/routes";
import { countOpenQuestions } from "@/lib/open-questions-subscription";
import { createClient } from "@/lib/supabase/server";
import { InboxBadge } from "@/app/dashboard/inbox-badge";

// The dashboard navigation, for members only. Pages keep their own login and membership
// redirects; without a user or a membership this renders the page alone.
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return children;
  }
  const tenants = await loadMemberTenants(supabase);
  if (tenants.length === 0) {
    return children;
  }
  const openCount = await countOpenQuestions(supabase);
  const memberships = await loadMemberships(supabase, user.id);
  const isOwner = memberships.some((membership) => canManageBilling(membership.role));
  const managesPayouts = memberships.some((membership) => canManagePayouts(membership.role));

  return (
    <>
      <nav aria-label="Dashboard">
        <Link href="/dashboard">Dashboard</Link> <Link href={inboxPath}>Inbox</Link>{" "}
        <InboxBadge initialCount={openCount ?? 0} />
        {bookingsEnabled() ? (
          <>
            {" "}
            <Link href={bookingsPath}>Bookings</Link>
          </>
        ) : null}
        {isOwner ? (
          <>
            {" "}
            <Link href={planPath}>Plan</Link>
          </>
        ) : null}
        {managesPayouts ? (
          <>
            {" "}
            <Link href={payoutsPath}>Payouts</Link>
          </>
        ) : null}
      </nav>
      {children}
    </>
  );
}
