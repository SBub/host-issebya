import { fireEvent, screen } from "@testing-library/dom";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormState } from "@/lib/form-state";
import { MIXED_UNIT_CODES_WARNING } from "@/lib/kb-warnings";

// The mixed entry warning (issue #130) is live and never blocks the save; the secret checkbox
// reflects the saved value.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { KbForm } = await import("@/app/dashboard/kb-form");

afterEach(cleanup);

const UNITS = [
  { id: "00000000-0000-0000-0002-00000000001a", name: "Apartment 1A" },
  { id: "00000000-0000-0000-0002-00000000001b", name: "Apartment 1B" },
];

const action = vi.fn(async (prev: FormState, _formData: FormData) => prev);

function renderForm(initial: Record<string, string>) {
  render(<KbForm action={action} initial={initial} units={UNITS} submitLabel="Save entry" />);
}

const MIXED = {
  title: "Key boxes",
  body: "Apartment 1A: code 5813. Apartment 1B: code 6047.",
  applies_to: "",
  secret: "on",
};

describe("KbForm mixed entry warning", () => {
  it("shows the warning for a saved whole-property entry with two units' codes", () => {
    renderForm(MIXED);
    expect(screen.getByRole("status").textContent).toBe(MIXED_UNIT_CODES_WARNING);
    expect((screen.getByRole("button", { name: "Save entry" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("hides the warning when the entry applies to one unit", () => {
    renderForm(MIXED);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: UNITS[0]?.id } });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("hides the warning when the text has no codes", () => {
    renderForm(MIXED);
    fireEvent.change(screen.getByRole("textbox", { name: /Text/ }), {
      target: { value: "Bins are in the courtyard." },
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the warning while typing a new mixed entry", () => {
    renderForm({ title: "", body: "", applies_to: "", secret: "" });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: /Text/ }), {
      target: { value: MIXED.body },
    });
    expect(screen.getByRole("status").textContent).toBe(MIXED_UNIT_CODES_WARNING);
  });
});

describe("KbForm secret checkbox", () => {
  it("renders checked for a saved secret entry and unchecked otherwise", () => {
    renderForm(MIXED);
    const box = screen.getByRole("checkbox", { name: /Contains codes or passwords/ });
    expect((box as HTMLInputElement).checked).toBe(true);
    cleanup();
    renderForm({ ...MIXED, secret: "" });
    expect(
      (screen.getByRole("checkbox", { name: /Contains codes or passwords/ }) as HTMLInputElement)
        .checked,
    ).toBe(false);
  });
});
