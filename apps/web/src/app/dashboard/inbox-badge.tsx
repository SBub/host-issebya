"use client";

import { Badge } from "@radix-ui/themes";
import { useEffect, useState } from "react";
import { subscribeToWaitingConversations } from "@/lib/open-questions-subscription";
import { createClient } from "@/lib/supabase/client";

function waitingLabel(count: number): string {
  return count === 1 ? "1 conversation waiting" : `${count} conversations waiting`;
}

// The live count of conversations waiting for an answer, next to the Inbox link; nothing when there
// are none.
export function InboxBadge({ initialCount }: { initialCount: number }) {
  const [count, setCount] = useState(initialCount);

  // Realtime is an external system: recount on every change of the caller's questions.
  useEffect(() => subscribeToWaitingConversations(createClient(), setCount), []);

  if (count <= 0) {
    return null;
  }
  return (
    <Badge color="red" radius="full" aria-label={waitingLabel(count)}>
      {count}
    </Badge>
  );
}
