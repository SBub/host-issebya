import { fireEvent, within } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InboxQuestion } from "@/lib/inbox";
import { ANSWERED_BY_TEAMMATE_TEXT } from "@/lib/inbox-live";

// The live inbox in a DOM: a teammate's answer keeps the drafting host's card, and a failed
// Dismiss leaves the card open (and still draft-protected) with an error line, while a redirect
// from Dismiss (expired session) propagates instead of showing that error line.

type QuestionChange = { id: string; status: string } | null;

const { capture, refresh, captured, answerQuestionAction, dismissQuestionAction } = vi.hoisted(
  () => ({
    capture: vi.fn(),
    answerQuestionAction: vi.fn(),
    refresh: vi.fn(),
    captured: { onChange: (_change: QuestionChange) => {} },
    dismissQuestionAction: vi.fn(),
  }),
);
vi.mock("next/navigation", async (importOriginal) => {
  const router = { refresh };
  return {
    ...(await importOriginal<typeof import("next/navigation")>()),
    useRouter: () => router,
  };
});
vi.mock("@/lib/analytics", () => ({ capture }));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/open-questions-subscription", () => ({
  subscribeToQuestionChanges: vi.fn(
    (_client: unknown, _topic: string, onChange: (change: QuestionChange) => void) => {
      captured.onChange = onChange;
      return () => {};
    },
  ),
}));
vi.mock("@/app/dashboard/inbox/actions", () => ({
  answerQuestionAction,
  dismissQuestionAction,
}));

const { InboxLiveRefresh } = await import("@/app/dashboard/inbox/inbox-live-refresh");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// 3 hours after every question's created_at.
const LOADED_AT = "2026-12-14T13:00:00Z";

function question(id: string, text: string): InboxQuestion {
  return {
    id,
    tenant_id: "00000000-0000-0000-0000-00000000000a",
    tenant_name: "Tenant A",
    conversation_id: "00000000-0000-0000-0004-00000000000a",
    property_id: "00000000-0000-0000-0001-00000000000a",
    property_unit_id: "00000000-0000-0000-0002-00000000000a",
    unit_name: "Unit A",
    guest_message: `Guest: ${text}`,
    question: text,
    created_at: "2026-12-14T10:00:00Z",
    context: [{ role: "guest", content: `Guest: ${text}`, created_at: "2026-12-14T10:00:00Z" }],
  };
}

const q1 = question("00000000-0000-0000-0008-0000000000c1", "Is there a sauna?");
const q2 = question("00000000-0000-0000-0008-0000000000c2", "Is there a lift?");

function card(container: HTMLElement, text: string): HTMLElement {
  const found = [...container.querySelectorAll("article")].find((article) =>
    article.textContent?.includes(text),
  );
  if (!found) throw new Error(`no card for ${text}`);
  return found;
}

function answerBox(article: HTMLElement): HTMLTextAreaElement {
  const box = article.querySelector('textarea[name="answer"]');
  if (!(box instanceof HTMLTextAreaElement)) throw new Error("no answer box");
  return box;
}

function sendButton(article: HTMLElement): HTMLButtonElement {
  return within(article).getByRole("button", { name: "Send answer" }) as HTMLButtonElement;
}

const DRAFT = "Yes, behind the house.";

class CatchBoundary extends Component<
  { children: ReactNode; onError: (error: unknown) => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  render(): ReactNode {
    return this.state.failed ? <p>boundary</p> : this.props.children;
  }
}

describe("InboxLiveRefresh in a DOM", () => {
  it("keeps the draft when a teammate answers, and Remove drops the card", () => {
    const { container, rerender } = render(
      <InboxLiveRefresh questions={[q1, q2]} showTenantName={false} loadedAt={LOADED_AT} />,
      { wrapper: Theme },
    );
    fireEvent.change(answerBox(card(container, q1.question)), { target: { value: DRAFT } });
    act(() => captured.onChange({ id: q1.id, status: "answered" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(<InboxLiveRefresh questions={[q2]} showTenantName={false} loadedAt={LOADED_AT} />);

    expect(container.querySelectorAll("article")).toHaveLength(2);
    const kept = card(container, q1.question);
    expect(within(kept).getByRole("status").textContent).toBe(ANSWERED_BY_TEAMMATE_TEXT);
    expect(within(kept).getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(sendButton(kept).disabled).toBe(true);
    expect(answerBox(kept).value).toBe(DRAFT);
    expect(within(kept).queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(within(kept).queryByText(/^waiting /)).toBeNull();
    expect(within(card(container, q2.question)).getByText("waiting 3 hours")).toBeTruthy();

    fireEvent.click(within(kept).getByRole("button", { name: "Remove" }));
    expect(container.querySelectorAll("article")).toHaveLength(1);
    expect(card(container, q2.question)).toBeTruthy();
  });

  it.each([
    ["saved", 90 * 60_000 + 59_000, [["inbox_answered", { question_age_minutes: 90 }]]],
    ["saved", -5 * 60_000, [["inbox_answered", { question_age_minutes: 0 }]]],
    ["error", 90 * 60_000, []],
  ] as const)("counts an answer that is %s after %i ms", async (status, age, expected) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(q1.created_at) + age);
    try {
      answerQuestionAction.mockResolvedValueOnce({ status, version: 1 });
      const { container } = render(
        <InboxLiveRefresh questions={[q1]} showTenantName={false} loadedAt={LOADED_AT} />,
        { wrapper: Theme },
      );
      const article = card(container, q1.question);
      fireEvent.change(answerBox(article), { target: { value: DRAFT } });
      await act(async () => {
        fireEvent.submit(article.querySelector("form") as HTMLFormElement);
      });
      expect(answerQuestionAction).toHaveBeenCalledTimes(1);
      expect(capture.mock.calls).toEqual(expected);
    } finally {
      clock.mockRestore();
    }
  });

  it("moves the waiting text on while the page stays open", () => {
    vi.useFakeTimers({ now: new Date(LOADED_AT) });
    try {
      const { container, unmount } = render(
        <InboxLiveRefresh questions={[q1]} showTenantName={false} loadedAt={LOADED_AT} />,
        { wrapper: Theme },
      );
      const article = card(container, q1.question);
      expect(within(article).getByText("waiting 3 hours")).toBeTruthy();
      act(() => vi.advanceTimersByTime(60 * 60_000));
      expect(within(article).getByText("waiting 4 hours")).toBeTruthy();
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a card open after a failed Dismiss", async () => {
    dismissQuestionAction.mockRejectedValueOnce(new Error("network down"));
    const { container, rerender } = render(
      <InboxLiveRefresh questions={[q1, q2]} showTenantName={false} loadedAt={LOADED_AT} />,
      { wrapper: Theme },
    );
    const dismiss = within(card(container, q1.question)).getByRole("button", { name: "Dismiss" });
    await act(async () => {
      fireEvent.click(dismiss);
    });
    expect(dismissQuestionAction).toHaveBeenCalledTimes(1);
    rerender(<InboxLiveRefresh questions={[q1, q2]} showTenantName={false} loadedAt={LOADED_AT} />);

    const open = card(container, q1.question);
    expect(within(open).getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(within(open).queryByRole("button", { name: "Remove" })).toBeNull();
    expect(within(open).queryByRole("status")).toBeNull();
    expect(sendButton(open).disabled).toBe(false);
    expect(within(open).getByRole("alert").textContent).toContain("Could not dismiss");

    // Fully open again: a teammate's answer while drafting keeps the card.
    fireEvent.change(answerBox(open), { target: { value: DRAFT } });
    act(() => captured.onChange({ id: q1.id, status: "answered" }));
    rerender(<InboxLiveRefresh questions={[q2]} showTenantName={false} loadedAt={LOADED_AT} />);
    const kept = card(container, q1.question);
    expect(within(kept).getByRole("status").textContent).toBe(ANSWERED_BY_TEAMMATE_TEXT);
    expect(answerBox(kept).value).toBe(DRAFT);
  });

  it("does not show a redirect as the dismiss error", async () => {
    const redirectError = Object.assign(new Error("NEXT_REDIRECT"), {
      // Next's redirect digest: NEXT_REDIRECT;<type>;<url>;<status>;
      digest: ["NEXT_REDIRECT", "replace", "/auth/session-expired", "307", ""].join(";"),
    });
    dismissQuestionAction.mockRejectedValueOnce(redirectError);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const caught: unknown[] = [];
    try {
      const { container } = render(
        <CatchBoundary onError={(error) => caught.push(error)}>
          <InboxLiveRefresh questions={[q1, q2]} showTenantName={false} loadedAt={LOADED_AT} />
        </CatchBoundary>,
        { wrapper: Theme },
      );
      const dismiss = within(card(container, q1.question)).getByRole("button", {
        name: "Dismiss",
      });
      await act(async () => {
        fireEvent.click(dismiss);
      });

      expect(dismissQuestionAction).toHaveBeenCalledTimes(1);
      expect(caught).toHaveLength(1);
      expect(String((caught[0] as { digest?: unknown }).digest)).toMatch(/^NEXT_REDIRECT/);
      expect(container.textContent).toContain("boundary");
      expect(container.textContent).not.toContain("Could not dismiss");
    } finally {
      consoleError.mockRestore();
    }
  });
});
