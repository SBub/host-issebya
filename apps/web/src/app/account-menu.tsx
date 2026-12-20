import { Button, Flex, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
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
      <Flex align="center" gap="3" wrap="wrap" justify="end">
        <Text size="2" color="gray">
          {user.email}
        </Text>
        {items.map((item) => (
          <Link asChild size="2" key={item.href}>
            <NextLink href={item.href}>{item.label}</NextLink>
          </Link>
        ))}
        <form action={signOut}>
          <Button type="submit" size="1" variant="soft">
            Log out
          </Button>
        </form>
      </Flex>
    </nav>
  );
}
