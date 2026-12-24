import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConsentResult } from "@/app/analytics/actions";

const { refresh, setAnalyticsConsent } = vi.hoisted(() => ({
  refresh: vi.fn(),
  setAnalyticsConsent: vi.fn<(choice: string) => Promise<ConsentResult>>(async () => ({
    status: "saved",
  })),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/analytics/actions", () => ({ setAnalyticsConsent }));

const { ConsentButtons } = await import("@/app/analytics/consent-buttons");

afterEach(() => {
  cleanup();
  refresh.mockClear();
  setAnalyticsConsent.mockClear();
});

type Name = "Accept" | "Decline";

function button(name: Name) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

async function choose(name: Name) {
  await act(async () => {
    fireEvent.click(button(name));
  });
}

function expectCurrent(current: Name, other: Name) {
  expect(button(current).disabled).toBe(true);
  expect(button(current).className).toContain("rt-variant-solid");
  expect(button(other).disabled).toBe(false);
  expect(button(other).className).not.toContain("rt-variant-solid");
}

describe("ConsentButtons", () => {
  it("offers two equal buttons while there is no choice", () => {
    render(<ConsentButtons consent={null} />, { wrapper: Theme });
    expect(button("Accept").disabled).toBe(false);
    expect(button("Decline").disabled).toBe(false);
    expect(button("Accept").className).toBe(button("Decline").className);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([
    ["Accept", "Decline", "Saved. You accepted analytics."],
    ["Decline", "Accept", "Saved. You declined analytics."],
  ] as const)("%s confirms the save and becomes the current choice", async (name, other, text) => {
    render(<ConsentButtons consent={null} />, { wrapper: Theme });
    await choose(name);
    expect(screen.getByRole("status").textContent).toBe(text);
    expectCurrent(name, other);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("marks the stored choice, and the other one after a change of mind", async () => {
    render(<ConsentButtons consent="denied" />, { wrapper: Theme });
    expectCurrent("Decline", "Accept");
    expect(screen.queryByRole("status")).toBeNull();
    await choose("Accept");
    expectCurrent("Accept", "Decline");
  });

  it("follows a choice made elsewhere, such as in the banner", () => {
    const { rerender } = render(<ConsentButtons consent={null} />, { wrapper: Theme });
    rerender(<ConsentButtons consent="granted" />);
    expectCurrent("Accept", "Decline");
  });

  it("keeps the stored choice when saving fails", async () => {
    render(<ConsentButtons consent="granted" />, { wrapper: Theme });
    setAnalyticsConsent.mockResolvedValueOnce({ status: "error" });
    await choose("Decline");
    expect(screen.getByRole("alert").textContent).toBe(
      "Your choice was not saved. Please try again.",
    );
    expect(screen.queryByRole("status")).toBeNull();
    expectCurrent("Accept", "Decline");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("hides the confirmation when a later save fails", async () => {
    render(<ConsentButtons consent={null} />, { wrapper: Theme });
    await choose("Accept");
    setAnalyticsConsent.mockRejectedValueOnce(new Error("offline"));
    await choose("Decline");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expectCurrent("Accept", "Decline");
  });
});
