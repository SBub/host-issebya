import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, expect, it, vi } from "vitest";
import type { FormState } from "@/lib/form-state";

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", () => ({ capture }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { ManageBillingForm, UpgradeForm } = await import("@/app/dashboard/plan/plan-forms");

afterEach(() => {
  cleanup();
  capture.mockClear();
});

it("counts Upgrade to Pro on submit, and never Manage billing", async () => {
  const action = vi.fn(async (prev: FormState, _formData: FormData) => prev);
  render(
    <Theme>
      <UpgradeForm action={action} requestId="r1" />
      <ManageBillingForm action={action} />
    </Theme>,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Manage billing" }));
  });
  expect(capture).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
  });
  expect(action).toHaveBeenCalledTimes(2);
  expect(capture.mock.calls).toEqual([["plan_upgrade_started"]]);
});
