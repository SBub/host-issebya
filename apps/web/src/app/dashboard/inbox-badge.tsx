"use client";

import { Badge } from "@radix-ui/themes";
import { useEffect, useState } from "react";
import { subscribeToOpenQuestions } from "@/lib/open-questions-subscription";
import { createClient } from "@/lib/supabase/client";

function openQuestionsLabel(count: number): string {
  return count === 1 ? "1 open question" : `${count} open questions`;
}

// The live count of open questions next to the Inbox link; nothing when there are none.
export function InboxBadge({ initialCount }: { initialCount: number }) {
  const [count, setCount] = useState(initialCount);

  // Realtime is an external system: recount on every change of the caller's questions.
  useEffect(() => subscribeToOpenQuestions(createClient(), setCount), []);

  if (count <= 0) {
    return null;
  }
  return (
    <Badge color="red" radius="full" aria-label={openQuestionsLabel(count)}>
      {count}
    </Badge>
  );
}
