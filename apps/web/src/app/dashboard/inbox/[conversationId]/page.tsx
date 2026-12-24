import { notFound } from "next/navigation";
import { inboxConversationPath } from "@/lib/routes";
import { isUuid } from "@/lib/uuid";
import { ChatList } from "@/app/chats/chat-list";
import { ChatsLayout } from "@/app/chats/chats-layout";
import { loadThreadMessages } from "@/app/chats/load-chats";
import { InboxThread } from "@/app/dashboard/inbox/inbox-thread";
import { loadHostInbox } from "@/app/dashboard/inbox/load-inbox";

// The host's inbox with one conversation open: the list on the left, the thread on the right with
// the answer form under it while a question waits, else the message box. A conversation outside the list (another
// tenant's, or the host's own thread as a guest) is a 404.
export default async function InboxConversationPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  if (!isUuid(conversationId)) {
    notFound();
  }
  const { supabase, conversations } = await loadHostInbox(inboxConversationPath(conversationId));
  const conversation = conversations.find((candidate) => candidate.id === conversationId);
  if (!conversation) {
    notFound();
  }
  const messages = await loadThreadMessages(supabase, conversationId);

  return (
    <main>
      <ChatsLayout
        focus="thread"
        list={
          <ChatList
            rows={conversations}
            activeId={conversationId}
            title="Inbox"
            emptyText="No conversations yet."
            hrefFor={inboxConversationPath}
          />
        }
        pane={
          <InboxThread
            key={conversationId}
            conversationId={conversationId}
            name={conversation.name}
            letter={conversation.letter}
            tenantName={conversation.caption ?? null}
            unit={conversation.unit}
            messages={messages}
            questions={conversation.questions}
            loadedAt={new Date().toISOString()}
          />
        }
      />
    </main>
  );
}
