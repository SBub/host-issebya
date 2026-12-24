"use client";

import { Flex, Text } from "@radix-ui/themes";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { CHATS_EMPTY_TEXT } from "@/lib/guest-chats";
import { inboxConversationPath } from "@/lib/routes";
import { useInboxRefresh } from "@/app/dashboard/inbox/use-inbox-refresh";

// The Radix sm breakpoint, from which ChatsLayout shows both panes.
const TWO_PANES_QUERY = "(min-width: 768px)";

// The right pane of /dashboard/inbox, with no conversation open. On a wide screen it opens the first
// one (the longest waiting, else the newest) by replacing the URL, so the URL pins the selection and
// a live refresh never switches the conversation under a draft. A phone stays on the list.
export function InboxIndexPane({ firstId }: { firstId: string | null }) {
  const router = useRouter();
  useInboxRefresh("list");

  // The viewport is an external system, unknown to the server.
  useEffect(() => {
    if (firstId && window.matchMedia(TWO_PANES_QUERY).matches) {
      router.replace(inboxConversationPath(firstId));
    }
  }, [firstId, router]);

  return (
    <Flex align="center" justify="center" height="100%" p="4">
      <Text color="gray">{firstId ? "Select a conversation." : CHATS_EMPTY_TEXT}</Text>
    </Flex>
  );
}
