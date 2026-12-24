import { Box, Flex, IconButton, Text } from "@radix-ui/themes";
import { ArrowUp } from "lucide-react";
import type { FormEvent, KeyboardEvent } from "react";
import { GUEST_MESSAGE_MAX_LENGTH } from "@/lib/guest-message-limits";

// Enter sends, Shift+Enter adds a line break.
function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
}

// The message box under a thread, shared by the guest's ChatThread and the host's InboxThread.
// Presentational only: useMessageSending holds the draft and sends.
export function MessageComposer({
  draft,
  onDraftChange,
  onSubmit,
  placeholder,
  notice,
}: {
  draft: string;
  onDraftChange: (draft: string) => void;
  onSubmit: () => void;
  placeholder: string;
  // Above the box: the rate limit line.
  notice: string | null;
}) {
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }

  return (
    <form onSubmit={handleSubmit}>
      {notice ? (
        <Text as="p" role="status" color="gray" size="2" mb="2">
          {notice}
        </Text>
      ) : null}
      <Box
        p="3"
        style={{
          border: "1px solid var(--gray-a7)",
          borderRadius: "var(--radius-5)",
          background: "var(--color-surface)",
        }}
      >
        <textarea
          aria-label="Message"
          placeholder={placeholder}
          rows={2}
          maxLength={GUEST_MESSAGE_MAX_LENGTH}
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
          style={{
            width: "100%",
            border: "none",
            outline: "none",
            resize: "none",
            background: "transparent",
            font: "inherit",
            fontSize: "var(--font-size-3)",
            color: "var(--gray-12)",
          }}
        />
        <Flex justify="end">
          <IconButton
            type="submit"
            aria-label="Send"
            radius="full"
            size="2"
            disabled={draft.trim() === ""}
          >
            <ArrowUp size={18} />
          </IconButton>
        </Flex>
      </Box>
    </form>
  );
}
