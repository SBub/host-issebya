import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { subscribeToQuestionChanges, type QuestionChange } from "@/lib/open-questions-subscription";
import { createClient } from "@/lib/supabase/client";

// Keeps an inbox page live without writing anything: Realtime is an external system, and a refresh
// re-runs the server page under RLS. It refreshes on every question change and every new message;
// not on the first join (the page was just rendered), but on a rejoin, to catch missed changes.
// scope ("list" or the conversation id) makes the topic, because the client hands out the old
// channel again for a topic that is still being removed. Pass a stable onQuestionChange: a new
// function subscribes again.
export function useInboxRefresh(
  scope: string,
  onQuestionChange?: (change: QuestionChange) => void,
): void {
  const router = useRouter();
  useEffect(
    () =>
      subscribeToQuestionChanges(
        createClient(),
        `inbox:${scope}`,
        (change) => {
          onQuestionChange?.(change);
          router.refresh();
        },
        { skipFirstJoin: true, newMessages: true },
      ),
    [router, scope, onQuestionChange],
  );
}
