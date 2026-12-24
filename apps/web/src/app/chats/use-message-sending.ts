import { useState, type Dispatch } from "react";
import {
  deliver,
  newClientMessageId,
  type ThreadAction,
  type ThreadMessage,
  type Viewer,
} from "@/lib/chat-thread";
import type { SendMessageResult } from "@/lib/guest-messages";

// The draft, the rate limit line, Send and Retry of a thread, shared by the guest's ChatThread and
// the host's InboxThread. The messages stay in the caller's threadReducer.
export function useMessageSending({
  role,
  dispatch,
  send,
  limitText,
  onStart,
  onSettled,
}: {
  role: Viewer;
  dispatch: Dispatch<ThreadAction>;
  send: (clientMessageId: string, content: string) => Promise<SendMessageResult>;
  limitText: (retryAfterSeconds: number) => string;
  // On every Send and Retry, before the message leaves.
  onStart?: () => void;
  onSettled?: (action: ThreadAction) => void;
}) {
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  async function start(message: Pick<ThreadMessage, "clientMessageId" | "content">) {
    setNotice(null);
    onStart?.();
    const action = await deliver(message, send);
    dispatch(action);
    onSettled?.(action);
    if (action.type === "limited") {
      // Nothing was sent: give the text back before anything typed since.
      setNotice(limitText(action.retryAfterSeconds));
      setDraft((current) => (current ? `${message.content}\n${current}` : message.content));
    }
  }

  function submit() {
    const content = draft.trim();
    if (!content) return;
    const clientMessageId = newClientMessageId();
    dispatch({ type: "queued", clientMessageId, content, role });
    setDraft("");
    void start({ clientMessageId, content });
  }

  function retry(message: ThreadMessage) {
    if (!message.clientMessageId) return;
    dispatch({ type: "retry", clientMessageId: message.clientMessageId });
    void start(message);
  }

  return { draft, setDraft, notice, submit, retry };
}
