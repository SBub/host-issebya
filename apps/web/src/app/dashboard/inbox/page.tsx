import { inboxConversationPath, inboxPath } from "@/lib/routes";
import { ChatList } from "@/app/chats/chat-list";
import { ChatsLayout } from "@/app/chats/chats-layout";
import { InboxIndexPane } from "@/app/dashboard/inbox/inbox-index-pane";
import { loadHostInbox } from "@/app/dashboard/inbox/load-inbox";

// The host's inbox without an open conversation (issues #51 and #298): every guest conversation of
// the caller's tenants, the waiting ones first. On a wide screen InboxIndexPane opens the first.
export default async function InboxPage() {
  const { conversations } = await loadHostInbox(inboxPath);

  return (
    <main>
      <ChatsLayout
        focus="list"
        list={
          <ChatList
            rows={conversations}
            title="Inbox"
            emptyText="No conversations yet."
            hrefFor={inboxConversationPath}
          />
        }
        pane={<InboxIndexPane firstId={conversations.at(0)?.id ?? null} />}
      />
    </main>
  );
}
