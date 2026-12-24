import { fireEvent, screen } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SENT_TO_HOST_TEXT, TYPING_TEXT } from "@/lib/chat-thread";
import type { SendMessageResult } from "@/lib/guest-messages";

// The guest chat's rate limit line, the kept draft and the "sent to the host" note (issue #267).

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", () => ({ capture }));
const sendMessage = vi.hoisted(() =>
  vi.fn<
    (conversationId: string, clientId: string, content: string) => Promise<SendMessageResult>
  >(),
);
vi.mock("@/app/chats/actions", () => ({ sendMessage, markMessagesRead: async () => undefined }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({}) }));
vi.mock("@/lib/thread-subscription", () => ({ subscribeToThread: () => () => undefined }));

const { ChatThread } = await import("@/app/chats/[conversationId]/chat-thread");

const LIMIT_TEXT =
  "You have sent many messages in a short time. The host will see all of them. You can write again in 40 minutes.";

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  sendMessage.mockReset();
  capture.mockClear();
});

function renderChat(unitId: string | null = "u1") {
  render(<ChatThread conversationId="c1" unitId={unitId} initialMessages={[]} canSend />, {
    wrapper: Theme,
  });
}

const input = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const bubbles = () => screen.queryAllByRole("listitem");

// Presses Send and returns the function that settles the server action.
function send(content: string): (result: SendMessageResult) => Promise<void> {
  let settle: (result: SendMessageResult) => void = () => undefined;
  sendMessage.mockImplementationOnce(() => new Promise((resolve) => (settle = resolve)));
  type(content);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  return (result) => act(async () => settle(result));
}

let stored = 0;
function sent(toHost: boolean): SendMessageResult {
  stored += 1;
  return {
    status: "sent",
    id: `m${stored}`,
    createdAt: `2026-12-23T10:00:${String(stored).padStart(2, "0")}Z`,
    toHost,
  };
}

describe("ChatThread at the rate limit", () => {
  it("shows the calm line, keeps the text and leaves no bubble", async () => {
    renderChat();
    await send("One more thing")({ status: "limited", retryAfterSeconds: 2400 });
    expect(screen.getByRole("status").textContent).toBe(LIMIT_TEXT);
    expect(input().value).toBe("One more thing");
    expect(bubbles()).toHaveLength(0);
    expect(screen.queryByText(TYPING_TEXT)).toBeNull();
  });

  it("keeps what the guest typed while the message was on its way", async () => {
    renderChat();
    const settle = send("First");
    type("Second");
    await settle({ status: "limited", retryAfterSeconds: 2400 });
    expect(input().value).toBe("First\nSecond");
  });

  it("clears the line on the next Send", async () => {
    renderChat();
    await send("Too soon")({ status: "limited", retryAfterSeconds: 2400 });
    const settle = send("Later");
    expect(screen.queryByText(LIMIT_TEXT)).toBeNull();
    await settle(sent(true));
    expect(bubbles()).toHaveLength(1);
  });
});

describe("ChatThread and who answers", () => {
  it("says once that the message was sent to the host and never types", async () => {
    renderChat();
    const first = send("Hello");
    expect(screen.queryByText(TYPING_TEXT)).toBeNull();
    await first(sent(true));
    expect(screen.getAllByText(SENT_TO_HOST_TEXT)).toHaveLength(1);

    const second = send("Anyone there?");
    expect(screen.queryByText(TYPING_TEXT)).toBeNull();
    await second(sent(true));
    expect(bubbles()).toHaveLength(2);
    expect(screen.getAllByText(SENT_TO_HOST_TEXT)).toHaveLength(1);
    expect(bubbles()[0].textContent).toContain(SENT_TO_HOST_TEXT);
    expect(screen.queryByText(TYPING_TEXT)).toBeNull();
  });

  it("types and shows no note when the assistant answers", async () => {
    renderChat();
    await send("Hello")(sent(false));
    expect(screen.getByText(TYPING_TEXT)).toBeTruthy();
    expect(screen.queryByText(SENT_TO_HOST_TEXT)).toBeNull();
  });
});

describe("ChatThread analytics", () => {
  it("counts a stored question by ids only, and a refusal at the limit", async () => {
    renderChat();
    await send("Is there a crib?")(sent(true));
    expect(capture.mock.calls).toEqual([
      ["question_asked", { unit_id: "u1", conversation_id: "c1" }],
    ]);
    capture.mockClear();
    await send("Hello?")({ status: "limited", retryAfterSeconds: 60 });
    expect(capture.mock.calls).toEqual([["chat_limit_hit", { unit_id: "u1" }]]);
  });

  it("counts nothing when the message was refused, or the unit was deleted", async () => {
    renderChat();
    await send("Hello")({ status: "refused" });
    cleanup();
    renderChat(null);
    await send("Hello")(sent(true));
    expect(capture).not.toHaveBeenCalled();
  });
});
