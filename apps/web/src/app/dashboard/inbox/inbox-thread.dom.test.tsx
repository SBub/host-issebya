import { fireEvent, screen, within } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { Component, type ComponentProps, type ReactNode } from "react";
import { Theme } from "@radix-ui/themes";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { MessageRow } from "@/lib/chat-thread";
import { NEEDS_ANSWER_TEXT, NO_QUESTION_TEXT, type InboxQuestion } from "@/lib/host-inbox";
import { ANSWERED_BY_TEAMMATE_TEXT } from "@/lib/inbox-live";

// The host's conversation pane in a DOM: the thread, one form for the oldest open question, a
// teammate's answer keeps the drafting host's form, and a failed Dismiss leaves the form open (and
// still draft-protected) with an error line, while a redirect from Dismiss (expired session)
// propagates instead of showing that error line.

type QuestionChange = { id: string; status: string } | null;

const { capture, refresh, captured, answerQuestionAction, dismissQuestionAction } = vi.hoisted(
  () => ({
    capture: vi.fn(),
    answerQuestionAction: vi.fn(),
    refresh: vi.fn(),
    captured: { topics: [] as string[], onChange: (_change: QuestionChange) => {} },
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
    (_client: unknown, topic: string, onChange: (change: QuestionChange) => void) => {
      captured.topics.push(topic);
      captured.onChange = onChange;
      return () => {};
    },
  ),
}));
vi.mock("@/app/dashboard/inbox/actions", () => ({
  answerQuestionAction,
  dismissQuestionAction,
}));

const { InboxThread } = await import("@/app/dashboard/inbox/inbox-thread");

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  captured.topics = [];
});

// 3 hours after every question's created_at.
const LOADED_AT = "2026-12-14T13:00:00Z";
const CONVERSATION = "00000000-0000-0000-0004-00000000000a";
const DRAFT = "Yes, behind the house.";

function message(id: string, role: string, content: string, toHost = false): MessageRow {
  return {
    id,
    role,
    content,
    created_at: "2026-12-14T10:00:00Z",
    client_message_id: null,
    reply_to_message_id: null,
    to_host: toHost,
  };
}

const MESSAGES = [
  message("m1", "guest", "Is there a sauna?"),
  message("m2", "assistant", "I asked the host."),
  message("m3", "guest", "And a lift?"),
  message("m4", "host", "Let me check."),
];

function question(id: string, messageId: string, text: string): InboxQuestion {
  return { id, message_id: messageId, question: text, created_at: "2026-12-14T10:00:00Z" };
}

const q1 = question("00000000-0000-0000-0008-0000000000c1", "m1", "Sauna available?");
const q2 = question("00000000-0000-0000-0008-0000000000c2", "m3", "Lift available?");
const q3 = question("00000000-0000-0000-0008-0000000000c3", "gone", "Pool available?");

function pane(questions: InboxQuestion[], props: Partial<ComponentProps<typeof InboxThread>> = {}) {
  return (
    <InboxThread
      conversationId={CONVERSATION}
      name="Unit A"
      letter="U"
      tenantName={null}
      unit={{ id: "00000000-0000-0000-0002-00000000000a", name: "Unit A" }}
      messages={MESSAGES}
      questions={questions}
      loadedAt={LOADED_AT}
      {...props}
    />
  );
}

const show = (questions: InboxQuestion[], props?: Parameters<typeof pane>[1]) =>
  render(pane(questions, props), { wrapper: Theme });

const answerBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: /Your reply/ });
const faqTitle = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Question" }).value;
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const type = (value: string) => fireEvent.change(answerBox(), { target: { value } });
const bubble = (text: string) =>
  screen.getByText(text, { exact: false, selector: "li p" }).closest("li");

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

describe("InboxThread", () => {
  it("shows the thread from the host's side, with only the waiting message highlighted", () => {
    show([q1], { tenantName: "Tenant A" });
    const bubbles = screen.getAllByRole("listitem");
    expect(bubbles.map((item) => item.querySelector("strong")?.textContent)).toEqual([
      "Guest",
      "Assistant",
      "Guest",
      "You",
    ]);
    expect(bubbles.map((item) => item.className.includes("rt-r-ai-end"))).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(within(bubbles[0]).getByText(NEEDS_ANSWER_TEXT)).toBeTruthy();
    expect(screen.getAllByText(NEEDS_ANSWER_TEXT)).toHaveLength(1);
    expect(screen.getByText("Tenant A")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to inbox" }).getAttribute("href")).toBe(
      "/dashboard/inbox",
    );
    expect(captured.topics).toEqual([`inbox:${CONVERSATION}`]);
  });

  it("highlights the newest message attached to a direct item", () => {
    show([question("q", "d1", "New message from the guest")], {
      messages: [message("d1", "guest", "Parking?", true), message("d2", "guest", "A crib?", true)],
    });
    expect(within(bubble("A crib?") as HTMLElement).getByText(NEEDS_ANSWER_TEXT)).toBeTruthy();
    expect(screen.getAllByText(NEEDS_ANSWER_TEXT)).toHaveLength(1);
  });

  it("is read-only when no question waits", () => {
    show([]);
    expect(screen.getByText(NO_QUESTION_TEXT)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(NEEDS_ANSWER_TEXT)).toBeNull();
    expect(screen.queryByText(/^waiting /)).toBeNull();
  });

  it("answers the oldest question first, then shows the next with an empty form", async () => {
    answerQuestionAction.mockResolvedValue({ status: "saved", version: 1 });
    const { container, rerender } = show([q1, q2, q3]);
    expect(faqTitle()).toBe("Is there a sauna?");
    expect(screen.getByText("2 more questions are waiting in this conversation.")).toBeTruthy();

    type(DRAFT);
    await act(async () => {
      fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    });
    expect(answerQuestionAction.mock.calls[0][0]).toBe(q1.id);
    rerender(pane([q2, q3]));

    expect(faqTitle()).toBe("And a lift?");
    expect(answerBox().value).toBe("");
    expect(screen.getByText("1 more question is waiting in this conversation.")).toBeTruthy();
    expect(within(bubble("And a lift?") as HTMLElement).getByText(NEEDS_ANSWER_TEXT)).toBeTruthy();

    // A question whose message is not loaded falls back to the question's own text.
    rerender(pane([q3]));
    expect(faqTitle()).toBe("Pool available?");
    expect(screen.queryByText(/more question/)).toBeNull();
  });

  it("keeps the form and its draft when a new question or message arrives", () => {
    const { rerender } = show([q1]);
    type(DRAFT);
    act(() => captured.onChange(null));
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(pane([q1, q2], { messages: [...MESSAGES, message("m5", "guest", "Hello?")] }));
    expect(answerBox().value).toBe(DRAFT);
    expect(faqTitle()).toBe("Is there a sauna?");
    expect(bubble("Hello?")).toBeTruthy();
  });

  it("keeps the draft when a teammate answers, and Remove moves on", () => {
    const { rerender } = show([q1, q2]);
    type(DRAFT);
    act(() => captured.onChange({ id: q1.id, status: "answered" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(pane([q2]));

    expect(screen.getByRole("status").textContent).toBe(ANSWERED_BY_TEAMMATE_TEXT);
    expect(button("Send answer").disabled).toBe(true);
    expect(answerBox().value).toBe(DRAFT);
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(screen.queryByText(/^waiting /)).toBeNull();
    expect(screen.queryByText(NEEDS_ANSWER_TEXT)).toBeNull();
    expect(screen.getByText("1 more question is waiting in this conversation.")).toBeTruthy();

    fireEvent.click(button("Remove"));
    expect(screen.queryByRole("status")).toBeNull();
    expect(answerBox().value).toBe("");
    expect(faqTitle()).toBe("And a lift?");
    expect(screen.getByText("waiting 3 hours")).toBeTruthy();
  });

  it("drops a question a teammate closed when there is no draft", () => {
    const { rerender } = show([q1]);
    act(() => captured.onChange({ id: q1.id, status: "answered" }));
    rerender(pane([]));
    expect(screen.getByText(NO_QUESTION_TEXT)).toBeTruthy();
  });

  it.each([
    ["saved", 90 * 60_000 + 59_000, [["inbox_answered", { question_age_minutes: 90 }]]],
    ["saved", -5 * 60_000, [["inbox_answered", { question_age_minutes: 0 }]]],
    ["error", 90 * 60_000, []],
  ] as const)("counts an answer that is %s after %i ms", async (status, age, expected) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(q1.created_at) + age);
    try {
      answerQuestionAction.mockResolvedValueOnce({ status, version: 1 });
      const { container } = show([q1]);
      type(DRAFT);
      await act(async () => {
        fireEvent.submit(container.querySelector("form") as HTMLFormElement);
      });
      expect(answerQuestionAction).toHaveBeenCalledTimes(1);
      expect(capture.mock.calls).toEqual(expected);
      expect(screen.queryByText(NO_QUESTION_TEXT) !== null).toBe(status === "saved");
    } finally {
      clock.mockRestore();
    }
  });

  it("moves the waiting text on while the page stays open", () => {
    vi.useFakeTimers({ now: new Date(LOADED_AT) });
    try {
      const { unmount } = show([q1]);
      const waiting = screen.getByText("waiting 3 hours");
      expect(waiting.getAttribute("datetime")).toBe(q1.created_at);
      act(() => vi.advanceTimersByTime(60 * 60_000));
      expect(screen.getByText("waiting 4 hours")).toBeTruthy();
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the form open after a failed Dismiss", async () => {
    dismissQuestionAction.mockRejectedValueOnce(new Error("network down"));
    const { rerender } = show([q1, q2]);
    await act(async () => {
      fireEvent.click(button("Dismiss"));
    });
    expect(dismissQuestionAction.mock.calls).toEqual([[q1.id]]);
    rerender(pane([{ ...q1 }, q2]));

    expect(button("Dismiss")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("Send answer").disabled).toBe(false);
    expect(screen.getByRole("alert").textContent).toContain("Could not dismiss");

    // Fully open again: a teammate's answer while drafting keeps the form.
    type(DRAFT);
    act(() => captured.onChange({ id: q1.id, status: "answered" }));
    rerender(pane([q2]));
    expect(screen.getByRole("status").textContent).toBe(ANSWERED_BY_TEAMMATE_TEXT);
    expect(answerBox().value).toBe(DRAFT);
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
        <CatchBoundary onError={(error) => caught.push(error)}>{pane([q1])}</CatchBoundary>,
        { wrapper: Theme },
      );
      await act(async () => {
        fireEvent.click(button("Dismiss"));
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
