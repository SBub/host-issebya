import Link from "next/link";
import { bookingsEnabled } from "@/lib/env";
import { hasGuestProfile, isMember } from "@/lib/profiles";
import { accountMenuItems } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "@/app/account/actions";

// One login, two profiles: the menu switches between hosting and the caller's own chats, and logs
// out from any page. Renders nothing without a session.
export async function AccountMenu() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return null;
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

  return (
    <nav aria-label="Account">
      <span>{user.email}</span>
      <ul>
        {items.map((item) => (
          <li key={item.href}>
            <Link href={item.href}>{item.label}</Link>
          </li>
        ))}
        <li>
          <form action={signOut}>
            <button type="submit">Log out</button>
          </form>
        </li>
      </ul>
    </nav>
  );
}
