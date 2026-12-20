import { Card, Text } from "@radix-ui/themes";
import { notFound, redirect } from "next/navigation";
import { MESSAGE_COLUMNS, type MessageRow } from "@/lib/chat-thread";
import { loadConversationHostName } from "@/lib/guest-messages";
import { loadGuestProfile } from "@/lib/profiles";
import { CHAT_OFF_TEXT } from "@/lib/stay-view";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { PageHeader } from "@/app/page-header";
import { ChatThread } from "@/app/stay/[unitId]/chat-thread";

// The read-only history of a guest's conversation whose unit was deleted (property_unit_id null).
// A conversation that still has a unit lives on its /stay/<unitId> page.
export default async function ConversationHistoryPage({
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
  const { property_unit_id: unitId } = conversation as {
    id: string;
    property_unit_id: string | null;
  };
  if (unitId) {
    redirect(`/stay/${unitId}`);
  }

  const {
    data,
    error: messageError,
    status: messageStatus,
  } = await supabase
    .from("message")
    .select(MESSAGE_COLUMNS)
    .eq("conversation_id", conversationId)
    .order("created_at")
    .order("id");
  if (messageError) {
    return failOnDbError(
      { status: messageStatus, error: messageError },
      "Could not load the messages",
    );
  }
  const messages: MessageRow[] = data ?? [];
  const hostName = await loadConversationHostName(supabase, conversationId);

  return (
    <main>
      <PageHeader title="My chats" description="Unit no longer listed" />
      <Card size="2">
        <ChatThread
          conversationId={conversationId}
          initialMessages={messages}
          canSend={false}
          hostName={hostName}
        />
        <Text as="p" color="gray" mt="3">
          {CHAT_OFF_TEXT}
        </Text>
      </Card>
    </main>
  );
}
