import { fireEvent, screen } from "@testing-library/dom";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormState } from "@/lib/form-state";
import {
  MIXED_UNIT_CODES_WARNING,
  SPLIT_ENTRY_WARNING,
  TICKED_SHARED_NOTICE,
} from "@/lib/kb-warnings";

// The warnings are live and never block the save: a whole-property entry naming two or more units
// with codes shows the split warning and the Split into unit entries button (issue #149), one
// naming a single unit the mixed entry warning (issue #130), a ticked whole-property entry the
// never-sent notice. The secret checkbox reflects the stored or submitted value, is pre-ticked
// while the text looks like codes only on a new, unsubmitted unit entry (issues #136, #143, #149)
// and keeps the host's own click.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { KbForm } = await import("@/app/dashboard/kb-form");

afterEach(() => {
  cleanup();
  action.mockClear();
  splitAction.mockClear();
});

const UNITS = [
  { id: "00000000-0000-0000-0002-00000000001a", name: "Apartment 1A" },
  { id: "00000000-0000-0000-0002-00000000001b", name: "Apartment 1B" },
];

const action = vi.fn(async (prev: FormState, _formData: FormData) => prev);
const splitAction = vi.fn(async (prev: FormState, _formData: FormData) => prev);

function renderForm(initial: Record<string, string>, initialUpdatedAt?: string, withSplit = false) {
  render(
    <KbForm
      action={action}
      initial={initial}
      initialUpdatedAt={initialUpdatedAt}
      units={UNITS}
      submitLabel="Save entry"
      splitAction={withSplit ? splitAction : undefined}
    />,
  );
}

function statuses(): string[] {
  return screen.queryAllByRole("status").map((node) => node.textContent ?? "");
}

const MIXED = {
  title: "Key boxes",
  body: "Apartment 1A: code 5813. Apartment 1B: code 6047.",
  applies_to: "",
  secret: "on",
};

describe("KbForm split warning", () => {
  it("shows the split warning and the button for a whole-property entry with two units' codes", () => {
    renderForm(MIXED, undefined, true);
    expect(statuses()).toContain(SPLIT_ENTRY_WARNING);
    expect(statuses()).not.toContain(MIXED_UNIT_CODES_WARNING);
    expect(screen.getByRole("button", { name: "Split into unit entries" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save entry" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("shows no Split button without a split action", () => {
    renderForm(MIXED);
    expect(statuses()).toContain(SPLIT_ENTRY_WARNING);
    expect(screen.queryByRole("button", { name: "Split into unit entries" })).toBeNull();
  });

  it("opens one prefilled, ticked form per named unit after the main form", () => {
    renderForm(MIXED, undefined, true);
    fireEvent.click(screen.getByRole("button", { name: "Split into unit entries" }));
    const section = screen.getByRole("region", { name: "New unit entries" });
    const forms = section.querySelectorAll("form");
    expect(forms).toHaveLength(2);
    expect(document.querySelectorAll("form form")).toHaveLength(0);
    for (const [index, unit] of UNITS.entries()) {
      const form = forms[index] as HTMLFormElement;
      expect((form.elements.namedItem("title") as HTMLInputElement).value).toBe(
        `Key boxes (${unit.name})`,
      );
      expect((form.elements.namedItem("body") as HTMLTextAreaElement).value).toBe(MIXED.body);
      expect((form.elements.namedItem("applies_to") as HTMLSelectElement).value).toBe(unit.id);
      expect((form.elements.namedItem("secret") as HTMLInputElement).checked).toBe(true);
      expect(
        within(form).getByRole("button", { name: `Create entry for ${unit.name}` }),
      ).toBeTruthy();
      expect(within(form).queryByRole("button", { name: "Split into unit entries" })).toBeNull();
    }
  });

  it("saves each draft through the split action and keeps the others on screen", async () => {
    splitAction.mockImplementationOnce(async (prev: FormState, formData: FormData) => ({
      status: "saved",
      message: "Saved.",
      values: Object.fromEntries(
        [...formData.entries()].map(([key, value]) => [key, String(value)]),
      ),
      round: prev.round + 1,
    }));
    renderForm(MIXED, undefined, true);
    fireEvent.click(screen.getByRole("button", { name: "Split into unit entries" }));
    const section = screen.getByRole("region", { name: "New unit entries" });
    const first = section.querySelectorAll("form")[0] as HTMLFormElement;
    await act(async () => {
      fireEvent.submit(first);
    });
    expect(splitAction).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
    const submitted = splitAction.mock.calls[0]?.[1] as FormData;
    expect(submitted.get("applies_to")).toBe(UNITS[0]?.id);
    expect(submitted.get("secret")).toBe("on");
    expect(within(section).getByText("Saved.")).toBeTruthy();
    expect(section.querySelectorAll("form")).toHaveLength(2);
    expect(
      (
        within(section).getByRole("button", {
          name: `Create entry for ${UNITS[0]?.name}`,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("hides the split warning when the entry applies to one unit or has no codes", () => {
    renderForm(MIXED, undefined, true);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: UNITS[0]?.id } });
    expect(statuses()).toEqual([]);
    cleanup();
    renderForm(MIXED, undefined, true);
    fireEvent.change(screen.getByRole("textbox", { name: /Text/ }), {
      target: { value: "Bins are in the courtyard." },
    });
    expect(statuses()).not.toContain(SPLIT_ENTRY_WARNING);
  });

  it("shows the mixed entry warning for one named unit with codes", () => {
    renderForm({ title: "", body: "", applies_to: "", secret: "" });
    expect(statuses()).toEqual([]);
    fireEvent.change(screen.getByRole("textbox", { name: /Text/ }), {
      target: { value: "Apartment 1A: code 5813." },
    });
    expect(statuses()).toEqual([MIXED_UNIT_CODES_WARNING]);
  });
});

describe("KbForm ticked whole-property notice", () => {
  it("shows the never-sent notice when a whole-property entry is ticked", () => {
    renderForm({ title: "Safe", body: "Bins are in the courtyard.", applies_to: "", secret: "" });
    expect(statuses()).not.toContain(TICKED_SHARED_NOTICE);
    fireEvent.click(secretBox());
    expect(statuses()).toContain(TICKED_SHARED_NOTICE);
  });

  it("hides the notice once the entry applies to a unit", () => {
    renderForm(MIXED);
    expect(statuses()).toContain(TICKED_SHARED_NOTICE);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: UNITS[1]?.id } });
    expect(statuses()).not.toContain(TICKED_SHARED_NOTICE);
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
      values: { ...MIXED, applies_to: UNITS[0]?.id ?? "", secret: "" },
      round: prev.round + 1,
    }));
    renderForm({ title: "Key box", body: "", applies_to: UNITS[0]?.id ?? "", secret: "" });
    typeBody(MIXED.body);
    expect(secretBox().checked).toBe(true);
    fireEvent.click(secretBox());
    expect(await submittedSecret()).toBeNull();
    expect(secretBox().checked).toBe(false);
  });

  it("ticks a new unit entry itself while typing codes and submits secret=on", async () => {
    renderForm({ title: "Key box", body: "", applies_to: UNITS[0]?.id ?? "", secret: "" });
    expect(secretBox().checked).toBe(false);
    typeBody("Code 5813.");
    expect(secretBox().checked).toBe(true);
    expect(await submittedSecret()).toBe("on");
  });

  it("does not tick a new whole-property entry with codes (a shared front door code)", async () => {
    renderForm({ title: "Front door", body: "", applies_to: "", secret: "" });
    typeBody("The front door code is 4471.");
    expect(secretBox().checked).toBe(false);
    expect(await submittedSecret()).toBeNull();
  });

  it("keeps the host's untick while they type more codes", async () => {
    renderForm({ title: "Key box", body: "", applies_to: UNITS[0]?.id ?? "", secret: "" });
    typeBody("Code 5813.");
    fireEvent.click(secretBox());
    expect(secretBox().checked).toBe(false);
    typeBody("Code 5813. Safe 7239.");
    expect(secretBox().checked).toBe(false);
    expect(await submittedSecret()).toBeNull();
  });
});
