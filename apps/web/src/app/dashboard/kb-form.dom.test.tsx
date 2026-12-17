import { fireEvent, screen } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormState } from "@/lib/form-state";
import { MIXED_UNIT_CODES_WARNING } from "@/lib/kb-warnings";

// The mixed entry warning (issue #130) is live and never blocks the save; the secret checkbox
// reflects the stored or submitted value, is pre-ticked while the text looks like codes only on a
// new, unsubmitted entry (issues #136, #143) and keeps the host's own click.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { KbForm } = await import("@/app/dashboard/kb-form");

afterEach(() => {
  cleanup();
  action.mockClear();
});

const UNITS = [
  { id: "00000000-0000-0000-0002-00000000001a", name: "Apartment 1A" },
  { id: "00000000-0000-0000-0002-00000000001b", name: "Apartment 1B" },
];

const action = vi.fn(async (prev: FormState, _formData: FormData) => prev);

function renderForm(initial: Record<string, string>, initialUpdatedAt?: string) {
  render(
    <KbForm
      action={action}
      initial={initial}
      initialUpdatedAt={initialUpdatedAt}
      units={UNITS}
      submitLabel="Save entry"
    />,
  );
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

function secretBox(): HTMLInputElement {
  return screen.getByRole("checkbox", { name: /Contains codes or passwords/ }) as HTMLInputElement;
}

function typeBody(value: string): void {
  fireEvent.change(screen.getByRole("textbox", { name: /Text/ }), { target: { value } });
}

async function submittedSecret(): Promise<FormDataEntryValue | null> {
  const form = document.querySelector("form");
  if (!form) throw new Error("no form");
  await act(async () => {
    fireEvent.submit(form);
  });
  const formData = action.mock.calls.at(-1)?.[1];
  if (!formData) throw new Error("no submit");
  return formData.get("secret");
}

describe("KbForm secret checkbox", () => {
  it("renders checked for a saved secret entry and unchecked for one without codes", () => {
    renderForm(MIXED);
    expect(secretBox().checked).toBe(true);
    cleanup();
    renderForm({ ...MIXED, body: "Bins are in the courtyard.", secret: "" });
    expect(secretBox().checked).toBe(false);
  });

  it("shows a stored unticked entry unticked on edit, even when its text has codes", () => {
    renderForm({ ...MIXED, secret: "" }, "2026-12-17T10:00:00+00:00");
    expect(secretBox().checked).toBe(false);
  });

  it("keeps the stored untick after Saved.", async () => {
    action.mockImplementationOnce(async (prev: FormState) => ({
      status: "saved",
      message: "Saved.",
      values: { ...MIXED, secret: "" },
      updatedAt: "v2",
      round: prev.round + 1,
    }));
    renderForm({ ...MIXED, secret: "" }, "2026-12-17T10:00:00+00:00");
    expect(await submittedSecret()).toBeNull();
    expect(screen.getByText("Saved.")).toBeTruthy();
    expect(secretBox().checked).toBe(false);
    expect(await submittedSecret()).toBeNull();
  });

  it("keeps a new entry's submitted untick after an error", async () => {
    action.mockImplementationOnce(async (prev: FormState) => ({
      status: "error",
      message: "x",
      values: { ...MIXED, secret: "" },
      round: prev.round + 1,
    }));
    renderForm({ title: "Key boxes", body: "", applies_to: "", secret: "" });
    typeBody(MIXED.body);
    fireEvent.click(secretBox());
    expect(await submittedSecret()).toBeNull();
    expect(secretBox().checked).toBe(false);
  });

  it("ticks itself while typing codes and submits secret=on", async () => {
    renderForm({ title: "Key boxes", body: "", applies_to: "", secret: "" });
    expect(secretBox().checked).toBe(false);
    typeBody(MIXED.body);
    expect(secretBox().checked).toBe(true);
    expect(await submittedSecret()).toBe("on");
  });

  it("keeps the host's untick while they type more codes", async () => {
    renderForm({ title: "Key boxes", body: "", applies_to: "", secret: "" });
    typeBody(MIXED.body);
    fireEvent.click(secretBox());
    expect(secretBox().checked).toBe(false);
    typeBody(`${MIXED.body} Apartment 2A: code 7239.`);
    expect(secretBox().checked).toBe(false);
    expect(await submittedSecret()).toBeNull();
  });
});
