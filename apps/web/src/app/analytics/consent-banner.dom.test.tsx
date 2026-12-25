import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConsentResult } from "@/app/analytics/actions";

const setAnalyticsConsent = vi.hoisted(() =>
  vi.fn<(choice: string) => Promise<ConsentResult>>(async () => ({ status: "saved" })),
);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/analytics/actions", () => ({ setAnalyticsConsent }));

const { ConsentBanner } = await import("@/app/analytics/consent-banner");

afterEach(() => {
  cleanup();
  setAnalyticsConsent.mockClear();
});

async function choose(name: "Accept" | "Decline") {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

describe("ConsentBanner", () => {
  it("asks in a labelled region, with the privacy note and two equal buttons", () => {
    render(<ConsentBanner />, { wrapper: Theme });
    const banner = screen.getByRole("region", { name: "Analytics consent" });
    expect(banner.textContent).toContain("We use analytics to improve the site.");
    expect(screen.getByRole("link", { name: "Privacy" }).getAttribute("href")).toBe("/privacy");
    const [accept, decline] = screen.getAllByRole("button");
    expect(accept?.className).toBe(decline?.className);
  });

  it.each([
    ["Accept", "granted"],
    ["Decline", "denied"],
  ] as const)("%s stores %s", async (name, choice) => {
    render(<ConsentBanner />, { wrapper: Theme });
    await choose(name);
    expect(setAnalyticsConsent.mock.calls).toEqual([[choice]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when the choice was not saved, until a retry works", async () => {
    render(<ConsentBanner />, { wrapper: Theme });
    setAnalyticsConsent.mockResolvedValueOnce({ status: "error" });
    await choose("Accept");
    expect(screen.getByRole("alert").textContent).toContain("Your choice was not saved.");
    setAnalyticsConsent.mockRejectedValueOnce(new Error("offline"));
    await choose("Accept");
    expect(screen.getByRole("alert")).toBeTruthy();
    await choose("Accept");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
