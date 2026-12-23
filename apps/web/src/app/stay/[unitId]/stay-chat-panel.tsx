"use client";

import { Avatar, Box, Button, Flex, IconButton, Link, Text } from "@radix-ui/themes";
import { MessageCircle, X } from "lucide-react";
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { capture } from "@/lib/analytics";
import { avatarLetter } from "@/lib/guest-chats";
import { conversationLimitText } from "@/lib/rate-limit";
import { chatPath } from "@/lib/routes";
import { CHAT_OFF_TEXT } from "@/lib/stay-view";
import { ChatThread } from "@/app/chats/[conversationId]/chat-thread";
import { openStayChat, type StayChatResult } from "@/app/stay/[unitId]/actions";

type Open = Extract<StayChatResult, { kind: "open" }>;

// "Chat with us" floats at the bottom right of the listing. It opens the conversation in a panel on
// the right side of the page, so the guest keeps the listing in view; the same conversation is in
// Messages. A logged-out visitor goes through login first.
export function StayChatPanel({ unitId, unitName }: { unitId: string; unitName: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [chat, setChat] = useState<Open | null>(null);
  const [open, setOpen] = useState(false);
  // Why there is no chat to show; the next open asks again.
  const [notice, setNotice] = useState<string | null>(null);

  function handleOpen() {
    if (chat) {
      setOpen(true);
      return;
    }
    startTransition(async () => {
      const result = await openStayChat(unitId);
      if (result.kind === "login") {
        router.push(result.href);
      } else if (result.kind === "unavailable") {
        setNotice(CHAT_OFF_TEXT);
        setOpen(true);
      } else if (result.kind === "limited") {
        capture("chat_limit_hit", { unit_id: unitId });
        setNotice(conversationLimitText(result.retryAfterSeconds));
        setOpen(true);
      } else {
        setChat(result);
        setOpen(true);
      }
    });
  }

  return (
    <>
      {open ? null : (
        <Box position="fixed" style={{ right: 24, bottom: 24, zIndex: 10 }}>
          <Button
            type="button"
            size="4"
            radius="full"
            loading={pending}
            onClick={handleOpen}
            style={{ boxShadow: "var(--shadow-4)" }}
          >
            <MessageCircle size={20} aria-hidden="true" />
            Chat with us
          </Button>
        </Box>
      )}
      {open ? (
        <Flex
          direction="column"
          role="dialog"
          aria-label={`Chat about ${unitName}`}
          position="fixed"
          style={{
            right: 16,
            bottom: 16,
            top: 80,
            width: "min(420px, calc(100vw - 32px))",
            zIndex: 20,
            background: "var(--color-panel-solid)",
            border: "1px solid var(--gray-a5)",
            borderRadius: "var(--radius-5)",
            boxShadow: "var(--shadow-5)",
            overflow: "hidden",
          }}
        >
          <Flex align="center" gap="3" p="3" style={{ borderBottom: "1px solid var(--gray-a5)" }}>
            <Avatar radius="full" size="2" fallback={avatarLetter(unitName)} />
            <Flex direction="column" flexGrow="1" minWidth="0">
              <Text weight="medium" truncate>
                {unitName}
              </Text>
              {chat ? (
                <Link asChild size="1" color="gray">
                  <NextLink href={chatPath(chat.conversationId)}>Open in Messages</NextLink>
                </Link>
              ) : null}
            </Flex>
            <IconButton
              type="button"
              variant="ghost"
              radius="full"
              aria-label="Close chat"
              onClick={() => setOpen(false)}
            >
              <X size={18} />
            </IconButton>
          </Flex>
          <Box flexGrow="1" minHeight="0" position="relative">
            <Box position="absolute" inset="0">
              {chat ? (
                <ChatThread
                  key={chat.conversationId}
                  conversationId={chat.conversationId}
                  unitId={unitId}
                  initialMessages={chat.messages}
                  canSend
                />
              ) : notice ? (
                <Box p="4">
                  <Text as="p" color="gray" size="2">
                    {notice}
                  </Text>
                </Box>
              ) : null}
            </Box>
          </Box>
        </Flex>
      ) : null}
    </>
  );
}
