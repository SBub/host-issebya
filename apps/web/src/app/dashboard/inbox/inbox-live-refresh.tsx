"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { subscribeToQuestionChanges } from "@/lib/open-questions-subscription";
import { createClient } from "@/lib/supabase/client";

// Keeps the inbox list live without writing anything: Realtime is an external system, and a
// refresh re-runs the server page, so inbox_questions reads the list again under RLS. The refresh
// on SUBSCRIBED also catches changes between the server render and the join.
export function InboxLiveRefresh() {
  const router = useRouter();

  useEffect(
    () =>
      subscribeToQuestionChanges(createClient(), "unanswered_question:inbox", () =>
        router.refresh(),
      ),
    [router],
  );

  return null;
}
