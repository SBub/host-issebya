import { Badge, Box, Button, Flex, Strong, Text } from "@radix-ui/themes";
import { Children, type CSSProperties, type ReactNode } from "react";
import { RETRY_TEXT, senderLabel, type Viewer } from "@/lib/chat-thread";
import { plainText } from "@/lib/plain-text";

// The message bubbles of a thread, shared by the guest's ChatThread and the host's InboxThread.
// Presentational only: sending, Realtime and read receipts stay in those two.

// Radix colour tokens only (Box has no background prop): the guest's on the accent, the
// assistant's on gray, and a host reply on amber with a border so it stands apart.
function bubbleStyle(role: string): CSSProperties {
  if (role === "guest") {
    return { background: "var(--accent-a3)", borderRadius: "var(--radius-3)" };
  }
  if (role === "host") {
    return {
      background: "var(--amber-a4)",
      borderLeft: "3px solid var(--amber-9)",
      borderRadius: "var(--radius-3)",
    };
  }
  return { background: "var(--gray-a3)", borderRadius: "var(--radius-3)" };
}

// The guest's own messages sit on the right. A host sees the reverse: the guest on the left, the
// assistant and the hosts on the right.
function bubbleSide(role: string, viewer: Viewer): "start" | "end" {
  return (role === "guest") === (viewer === "guest") ? "end" : "start";
}

export function MessageList({ children }: { children: ReactNode }) {
  if (Children.count(children) === 0) {
    return (
      <Text as="p" color="gray" size="2">
        No messages yet.
      </Text>
    );
  }
  return (
    <Flex asChild direction="column" gap="2" p="0" m="0">
      <ul>{children}</ul>
    </Flex>
  );
}

// Inside a bubble that could not be sent.
export function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <Button type="button" size="1" variant="soft" onClick={onRetry}>
      {RETRY_TEXT}
    </Button>
  );
}

export function MessageBubble({
  role,
  content,
  viewer,
  status,
  action,
  note,
  highlight,
}: {
  role: string;
  content: string;
  viewer: Viewer;
  // After the text, e.g. "Sending...".
  status?: string | null;
  // Inside the bubble, under the text.
  action?: ReactNode;
  // Under the bubble.
  note?: ReactNode;
  // Outlines the bubble and shows this text on a badge above it.
  highlight?: string;
}) {
  const style = bubbleStyle(role);
  return (
    <Flex asChild direction="column" gap="1" align={bubbleSide(role, viewer)}>
      <li data-role={role}>
        {highlight ? (
          <Badge color="amber" size="1">
            {highlight}
          </Badge>
        ) : null}
        <Box
          px="3"
          py="2"
          maxWidth="80%"
          style={highlight ? { ...style, outline: "2px solid var(--amber-a7)" } : style}
        >
          <Text as="p" size="2" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            <Strong>{senderLabel(role, viewer)}</Strong>: {plainText(content)}
            {status ? (
              <Text as="span" size="1" color="gray">
                {` ${status}`}
              </Text>
            ) : null}
          </Text>
          {action}
        </Box>
        {note}
      </li>
    </Flex>
  );
}
