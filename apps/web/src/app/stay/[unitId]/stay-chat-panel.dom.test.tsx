import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, expect, it, vi } from "vitest";
import { conversationLimitText } from "@/lib/rate-limit";

const { capture, openStayChat } = vi.hoisted(() => ({ capture: vi.fn(), openStayChat: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ capture }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/stay/[unitId]/actions", () => ({ openStayChat }));
vi.mock("@/app/chats/[conversationId]/chat-thread", () => ({
  ChatThread: ({ unitId }: { unitId: string }) => <p>{`thread of ${unitId}`}</p>,
}));

const { StayChatPanel } = await import("@/app/stay/[unitId]/stay-chat-panel");

afterEach(() => {
  cleanup();
  capture.mockClear();
});

async function open(result: unknown) {
  openStayChat.mockResolvedValueOnce(result);
  render(<StayChatPanel unitId="u1" unitName="Unit A" />, { wrapper: Theme });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Chat with us" }));
  });
}

it("counts a new conversation refused at the limit", async () => {
  await open({ kind: "limited", retryAfterSeconds: 60 });
  expect(screen.getByText(conversationLimitText(60))).toBeTruthy();
  expect(capture.mock.calls).toEqual([["chat_limit_hit", { unit_id: "u1" }]]);
});

it("counts nothing when the chat opens, and tells the thread its unit", async () => {
  await open({ kind: "open", conversationId: "c1", messages: [] });
  expect(screen.getByText("thread of u1")).toBeTruthy();
  expect(capture).not.toHaveBeenCalled();
});
