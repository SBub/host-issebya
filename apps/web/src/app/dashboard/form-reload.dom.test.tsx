import { fireEvent, screen } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextFormState, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { CONFLICT_TEXT } from "@/lib/optimistic-update";

// The Reload flow after a lost update (issue #33): Reload refreshes the server page, and the newer
// server values remount the uncontrolled form (key={view.key}).

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { FormMessage } = await import("@/app/dashboard/form-message");
const { UnitForm } = await import("@/app/dashboard/unit-form");

afterEach(() => {
  cleanup();
  refresh.mockClear();
});

const v1: RawValues = {
  name: "Loft",
  type: "apartment",
  description: "Bright",
  max_guests: "4",
  nightly_price: "120.50",
  currency: "EUR",
  check_in_time: "15:00",
  check_out_time: "11:00",
  amenities: "Wi-Fi",
  house_rules: "",
  chat_enabled: "on",
};
const v2: RawValues = { ...v1, name: "Loft 2", max_guests: "3" };

function input(name: string): HTMLInputElement {
  const element = document.querySelector(`[name="${name}"]`);
  if (!(element instanceof HTMLInputElement)) {
    throw new Error(`no input ${name}`);
  }
  return element;
}

describe("Reload after a conflict", () => {
  it("refreshes the server page once", () => {
    render(<FormMessage state={{ status: "conflict", message: CONFLICT_TEXT, round: 1 }} />);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("remounts the unit form with the newer server values", async () => {
    const action = vi.fn(async (prev: FormState, _formData: FormData) =>
      nextFormState(prev, {
        status: "conflict",
        message: CONFLICT_TEXT,
        values: { ...v1, max_guests: "9" },
        updatedAt: "v1",
      }),
    );
    const { container, rerender } = render(
      <UnitForm
        action={action}
        initial={v1}
        initialUpdatedAt="v1"
        submitLabel="Save"
        feeBps={1000}
        plan="pro"
      />,
      { wrapper: Theme },
    );
    const form = container.querySelector("form");
    if (!form) throw new Error("no form");
    await act(async () => {
      fireEvent.submit(form);
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(CONFLICT_TEXT);
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(action).toHaveBeenCalledTimes(1);
    // The user's input is kept after the conflict.
    expect(input("max_guests").value).toBe("9");
    // The user keeps editing before Reload: an uncontrolled input the user changed only shows the
    // newer defaultValue when the form remounts.
    fireEvent.change(input("name"), { target: { value: "Loft edited" } });
    fireEvent.change(input("max_guests"), { target: { value: "7" } });

    rerender(
      <UnitForm
        action={action}
        initial={v2}
        initialUpdatedAt="v2"
        submitLabel="Save"
        feeBps={1000}
        plan="pro"
      />,
    );
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Loft 2");
    expect(input("max_guests").value).toBe("3");
    expect(input("loaded_updated_at").value).toBe("v2");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
