import { Flex, Text } from "@radix-ui/themes";
import { redirect } from "next/navigation";
import { CHATS_EMPTY_TEXT, type ChatListRow } from "@/lib/guest-chats";
import { loadGuestProfile } from "@/lib/profiles";
import { chatPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { ChatList } from "@/app/chats/chat-list";
import { ChatsLayout } from "@/app/chats/chats-layout";
import { loadGuestChats } from "@/app/chats/load-chats";

// The guest's inbox without an open conversation. It redirects to the newest conversation at every
// width (a server component cannot see the viewport); ?list=1, the phone back link, shows the list
// alone and never redirects. Without conversations it shows the empty state.
export default async function ChatsPage({
  searchParams,
}: {
  searchParams: Promise<{ list?: string | string[] }>;
}) {
  const { list } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=/chats");
  }

  const guest = await loadGuestProfile(supabase, user.id);
  const rows: ChatListRow[] = guest ? await loadGuestChats(supabase, guest.id) : [];
  if (rows.length > 0 && list !== "1") {
    redirect(chatPath(rows[0].id));
  }

  return (
    <main>
      <ChatsLayout
        focus="list"
        list={
          <ChatList rows={rows} title="Messages" emptyText="No chats yet." hrefFor={chatPath} />
        }
        pane={
          <Flex align="center" justify="center" height="100%" p="4">
            <Text color="gray">
              {rows.length > 0 ? "Select a conversation." : CHATS_EMPTY_TEXT}
            </Text>
          </Flex>
        }
      />
    </main>
  );
}
