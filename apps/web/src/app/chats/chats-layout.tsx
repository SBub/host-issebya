import { Flex } from "@radix-ui/themes";
import type { ReactNode } from "react";

// The viewport height under the app shell of src/app/layout.tsx: the top bar's vertical padding
// (Container py="3"), its one row (account menu, size="1" controls, var(--space-6)), the 1px
// Separator and the page Container's vertical padding (py="5"). Update it if the top bar changes.
const CHATS_HEIGHT =
  "calc(100dvh - 2 * var(--space-3) - var(--space-6) - 1px - 2 * var(--space-5))";

// The two-pane frame of the guest's /chats and the host's /dashboard/inbox: the list on the left, the conversation on the right,
// each scrolling on its own. Below the Radix sm breakpoint only one pane shows: the one in focus.
export function ChatsLayout({
  list,
  pane,
  focus,
}: {
  list: ReactNode;
  pane: ReactNode;
  focus: "list" | "thread";
}) {
  return (
    <Flex
      style={{
        height: CHATS_HEIGHT,
        minHeight: "420px",
        border: "1px solid var(--gray-a5)",
        borderRadius: "var(--radius-3)",
        overflow: "hidden",
      }}
    >
      <Flex
        direction="column"
        minHeight="0"
        flexShrink="0"
        display={focus === "list" ? "flex" : { initial: "none", sm: "flex" }}
        width={{ initial: "100%", sm: "320px" }}
        style={{ borderRight: "1px solid var(--gray-a5)" }}
      >
        {list}
      </Flex>
      <Flex
        direction="column"
        minHeight="0"
        minWidth="0"
        flexGrow="1"
        display={focus === "thread" ? "flex" : { initial: "none", sm: "flex" }}
      >
        {pane}
      </Flex>
    </Flex>
  );
}
