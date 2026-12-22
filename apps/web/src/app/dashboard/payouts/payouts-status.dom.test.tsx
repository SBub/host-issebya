import { cleanup, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PayoutsState } from "@/lib/connect";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { optionValues } from "@/testing/radix";
import { PayoutsStatus, type PayoutsActions } from "@/app/dashboard/payouts/payouts-forms";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const ACTIONS: PayoutsActions = {
  startOnboarding: async () => INITIAL_FORM_STATE,
  refreshStatus: async () => INITIAL_FORM_STATE,
  openStripeDashboard: async () => INITIAL_FORM_STATE,
};

const NOT_LINKED: PayoutsState = {
  linked: false,
  transfersActive: false,
  payoutsEnabled: false,
  detailsSubmitted: false,
  disabledReason: null,
  bookingsReady: false,
};

function show(state: PayoutsState, linkExpired = false) {
  return render(<PayoutsStatus state={state} linkExpired={linkExpired} actions={ACTIONS} />, {
    wrapper: Theme,
  });
}

// The status icon is an inline SVG; its namespace URL is not a leaked link.
const SVG_NS = 'xmlns="http://www.w3.org/2000/svg"';

describe("PayoutsStatus", () => {
  afterEach(() => {
    cleanup();
  });

  it("offers a country and Set up payouts when nothing is set up", () => {
    show(NOT_LINKED);
    expect(screen.getByRole("status").textContent).toBe("Not set up");
    expect(
      optionValues(screen.getByRole("combobox", { name: /Country of your bank account/ })),
    ).toContain("DE");
    expect(screen.getByRole("button", { name: "Set up payouts" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Refresh status" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Stripe dashboard" })).toBeNull();
  });

  it("explains a not ready account and offers Continue setup and Refresh status", () => {
    show({ ...NOT_LINKED, linked: true, disabledReason: "requirements.past_due" }, true);
    expect(screen.getByRole("status").textContent).toMatch(/^Stripe needs more information: /);
    expect(screen.getByText(/setup link expired/)).toBeTruthy();
    expect(screen.queryByLabelText(/Country/)).toBeNull();
    expect(screen.getByRole("button", { name: "Continue setup" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh status" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Stripe dashboard" })).toBeNull();
  });

  it("says ready and offers the Stripe dashboard", () => {
    const { container } = show({
      linked: true,
      transfersActive: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      disabledReason: null,
      bookingsReady: true,
    });
    expect(screen.getByRole("status").textContent).toBe("Ready to receive payouts");
    expect(screen.queryByRole("button", { name: /Set up payouts|Continue setup/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh status" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Stripe dashboard" })).toBeTruthy();
    expect(container.innerHTML.replaceAll(SVG_NS, "")).not.toMatch(/acct_|sk_|https?:/);
  });
});
