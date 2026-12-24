import { cleanup, render } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHATS_EMPTY_TEXT } from "@/lib/guest-chats";

// Opening the first conversation is a wide-screen behaviour: a phone keeps the list.

const { router, subscribe } = vi.hoisted(() => ({
  router: { refresh: vi.fn(), replace: vi.fn() },
  subscribe: vi.fn(
    (
      _client: unknown,
      _topic: string,
      _onChange: (change: null) => void,
      _options: { skipFirstJoin?: boolean; newMessages?: boolean },
    ) =>
      () => {},
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/open-questions-subscription", () => ({ subscribeToQuestionChanges: subscribe }));

const { InboxIndexPane } = await import("@/app/dashboard/inbox/inbox-index-pane");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderAt(width: number, firstId: string | null) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1]),
  }));
  return render(<InboxIndexPane firstId={firstId} />, { wrapper: Theme });
}

describe("InboxIndexPane", () => {
  it("opens the first conversation on a wide screen", () => {
    renderAt(1280, "c1");
    expect(router.replace.mock.calls).toEqual([["/dashboard/inbox/c1"]]);
  });

  it("stays on the list on a phone", () => {
    const { container } = renderAt(390, "c1");
    expect(router.replace).not.toHaveBeenCalled();
    expect(container.textContent).toBe("Select a conversation.");
  });

  it("stays without conversations", () => {
    const { container } = renderAt(1280, null);
    expect(router.replace).not.toHaveBeenCalled();
    expect(container.textContent).toBe(CHATS_EMPTY_TEXT);
  });

  it("refreshes on question changes and new messages", () => {
    renderAt(390, null);
    expect(subscribe).toHaveBeenCalledTimes(1);
    const [, topic, onChange, options] = subscribe.mock.calls[0];
    expect(topic).toBe("inbox:list");
    expect(options).toEqual({ skipFirstJoin: true, newMessages: true });
    onChange(null);
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });
});
