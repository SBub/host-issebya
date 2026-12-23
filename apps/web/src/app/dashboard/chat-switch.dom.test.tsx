import { fireEvent, screen } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";

const setChatEnabled = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/app/dashboard/actions", () => ({ setChatEnabled }));

const { ChatSwitch } = await import("@/app/dashboard/chat-switch");

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

afterEach(() => {
  cleanup();
  setChatEnabled.mockClear();
});

function renderSwitch(plan: string) {
  render(<ChatSwitch unitId={UNIT_ID} unitName="Loft" enabled={false} plan={plan} />, {
    wrapper: Theme,
  });
}

describe("ChatSwitch", () => {
  it("can be turned on on the Free plan and says the host answers", async () => {
    renderSwitch("free");
    const control = screen.getByRole<HTMLButtonElement>("switch", {
      name: "Guest messages (you answer in your Inbox) for Loft",
    });
    expect(control.disabled).toBe(false);
    expect(screen.getByText("Guest messages (you answer in your Inbox)")).toBeTruthy();
    await act(async () => {
      fireEvent.click(control);
    });
    expect(setChatEnabled).toHaveBeenCalledWith(UNIT_ID, true);
  });

  it("is the AI assistant on Pro", () => {
    renderSwitch("pro");
    expect(screen.getByRole("switch", { name: "AI assistant for Loft" })).toBeTruthy();
    expect(screen.getByText("AI assistant")).toBeTruthy();
  });
});
