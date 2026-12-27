import { act, cleanup, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";

// The badge next to the Inbox link: the number of waiting conversations, its label and its live
// update.

const { subscribe } = vi.hoisted(() => ({
  subscribe: vi.fn((_client: unknown, _onCount: (count: number) => void) => () => {}),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/open-questions-subscription", () => ({
  subscribeToWaitingConversations: subscribe,
}));

const { InboxBadge } = await import("@/app/dashboard/inbox-badge");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderBadge(initialCount: number) {
  return render(<InboxBadge initialCount={initialCount} />, { wrapper: Theme });
}

describe("InboxBadge", () => {
  it("names one waiting conversation", () => {
    renderBadge(1);
    expect(screen.getByLabelText("1 conversation waiting").textContent).toBe("1");
  });

  it("names several waiting conversations", () => {
    renderBadge(2);
    expect(screen.getByLabelText("2 conversations waiting").textContent).toBe("2");
  });

  it("shows nothing at 0 and follows the live count", () => {
    const { container } = renderBadge(0);
    expect(container.textContent).toBe("");
    expect(subscribe).toHaveBeenCalledTimes(1);
    const [, onCount] = subscribe.mock.calls[0];

    act(() => onCount(2));
    expect(screen.getByLabelText("2 conversations waiting").textContent).toBe("2");

    act(() => onCount(0));
    expect(container.textContent).toBe("");
  });
});
