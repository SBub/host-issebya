import { Text } from "@radix-ui/themes";
import { notFound, redirect } from "next/navigation";
import { avatarLetter, DELETED_UNIT_TEXT } from "@/lib/guest-chats";
import { loadGuestProfile } from "@/lib/profiles";
import { chatListPath, chatPath } from "@/lib/routes";
import { CHAT_OFF_TEXT } from "@/lib/stay-view";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { ChatHeader } from "@/app/chats/[conversationId]/chat-header";
import { ChatThread } from "@/app/chats/[conversationId]/chat-thread";
import { ChatList } from "@/app/chats/chat-list";
import { ChatsLayout } from "@/app/chats/chats-layout";
import { loadGuestChats, loadThreadMessages } from "@/app/chats/load-chats";

// The guest's inbox with one conversation open: the list on the left, the conversation on the
// right (a header linking to the stay page, the messages, the message box). The message box shows
// while the unit's chat is available; a deleted unit's or a chat-off unit's thread is read-only.
export default async function ConversationPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  if (!isUuid(conversationId)) {
    notFound();
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=/chats/${conversationId}`);
  }

  const guest = await loadGuestProfile(supabase, user.id);
  if (!guest) {
    notFound();
  }

  // The guest_id filter keeps the threads of the caller's own tenant (as a host) out.
  const {
    data: conversation,
    error: conversationError,
    status: conversationStatus,
  } = await supabase
    .from("conversation")
    .select("id, property_unit_id")
    .eq("id", conversationId)
    .eq("guest_id", guest.id)
    .maybeSingle();
  if (conversationError) {
    return failOnDbError(
      { status: conversationStatus, error: conversationError },
      "Could not load the conversation",
    );
  }
  if (!conversation) {
    notFound();
  }

  const messages = await loadThreadMessages(supabase, conversationId);

  // The list's unit lookup also names this conversation's unit and says whether chat is on.
  const rows = await loadGuestChats(supabase, guest.id);
  const row = rows.find((candidate) => candidate.id === conversationId);
  const unitId = row?.unitId ?? null;
  const name = row?.name ?? DELETED_UNIT_TEXT;
  const canSend = unitId !== null && (row?.chatAvailable ?? false);

  return (
    <main>
      <ChatsLayout
        focus="thread"
        list={
          <ChatList
            rows={rows}
            activeId={conversationId}
            title="Messages"
            emptyText="No chats yet."
            hrefFor={chatPath}
          />
        }
        pane={
          <>
            <ChatHeader
              name={name}
              letter={avatarLetter(name)}
              href={unitId ? `/stay/${unitId}` : null}
              back={{ href: chatListPath, label: "Back to chats" }}
            />
            <ChatThread
              key={conversationId}
              conversationId={conversationId}
              unitId={unitId}
              initialMessages={messages}
              canSend={canSend}
              footer={
                canSend ? null : (
                  <Text as="p" color="gray" size="2">
                    {CHAT_OFF_TEXT}
                  </Text>
                )
              }
            />
          </>
        }
      />
    </main>
  );
}
