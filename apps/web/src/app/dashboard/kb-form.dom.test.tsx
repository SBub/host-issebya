import { fireEvent, screen } from "@testing-library/dom";
import { act, cleanup, render, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormState } from "@/lib/form-state";
import { chooseOption, isTicked } from "@/testing/radix";
import {
  DELETE_ANYWAY_QUESTION,
  DELETE_ORIGINAL_NOTICE,
  DROPPED_LINES_NOTICE,
  MIXED_UNIT_CODES_WARNING,
  SPLIT_ENTRY_WARNING,
  TICKED_SHARED_NOTICE,
  UNSAVED_CODES_NOTICE,
} from "@/lib/kb-warnings";

// The warnings are live and never block the save: a whole-property entry naming two or more units
// with codes shows the split warning and the Split into unit entries button (issue #149), one
// naming a single unit the mixed entry warning (issue #130), a ticked whole-property entry the
// never-sent notice. The secret checkbox reflects the stored or submitted value, is pre-ticked
// while the text looks like codes only on a new, unsubmitted unit entry (issues #136, #143, #149)
// and keeps the host's own click. Each split draft starts with only its unit's text, a unit entry
// naming another unit shows the other-unit warning, and after a draft of a saved whole-property
// entry saves, the form offers to delete the original (issue #167). Since issue #175 a code-like
// line naming no unit is copied into no draft, the drafts open under a notice listing every line
// not copied, and the delete offer waits until every draft has saved. Since issue #180 no code-like
// line or sentence is copied into any draft (a non-code line only when it holds its unit's full
// name), each unsaved draft has a Discard this draft button, the delete offer shows once at least
// one draft is saved and none is unsaved, and the edit page's Delete entry button is rendered by
// the form and hidden while a split has unsaved drafts. Since issue #185 the Split button is hidden
// while a split has drafts on screen, and when a code line of the original is in no saved draft
// body, Delete original entry first lists those lines and asks before deleting.

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", () => ({ capture }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { KbForm } = await import("@/app/dashboard/kb-form");

afterEach(() => {
  cleanup();
  action.mockClear();
  splitAction.mockClear();
  capture.mockClear();
  deleteAction.mockClear();
});

const UNITS = [
  { id: "00000000-0000-0000-0002-00000000001a", name: "Apartment 1A" },
  { id: "00000000-0000-0000-0002-00000000001b", name: "Apartment 1B" },
];

const action = vi.fn(async (prev: FormState, _formData: FormData) => prev);
const splitAction = vi.fn(async (prev: FormState, _formData: FormData) => prev);
const deleteAction = vi.fn(async () => {});

function renderForm(
  initial: Record<string, string>,
  initialUpdatedAt?: string,
  withSplit = false,
  withDelete = false,
) {
  render(
    <KbForm
      action={action}
      initial={initial}
      initialUpdatedAt={initialUpdatedAt}
      units={UNITS}
      submitLabel="Save entry"
      splitAction={withSplit ? splitAction : undefined}
      deleteAction={withDelete ? deleteAction : undefined}
    />,
    { wrapper: Theme },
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

  it("opens one ticked form per named unit, copying no code into any of them", () => {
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
      const body = (form.elements.namedItem("body") as HTMLTextAreaElement).value;
      expect(body).toBe("");
      expect(body).not.toContain("5813");
      expect(body).not.toContain("6047");
      expect((form.elements.namedItem("applies_to") as HTMLInputElement).value).toBe(unit.id);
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
    chooseOption(screen.getByRole("combobox", { name: /Applies to/ }), UNITS[0]?.id ?? "");
    expect(statuses()).not.toContain(SPLIT_ENTRY_WARNING);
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

describe("KbForm other-unit warning", () => {
  const OTHER_UNIT_WARNING =
    "This entry is only for Apartment 1A, but it mentions Apartment 1B. Remove other units' codes.";

  it("warns when a unit entry names another unit, without blocking the save", () => {
    renderForm({
      title: "Key box",
      body: "Apartment 1B: code 6047.",
      applies_to: UNITS[0]?.id ?? "",
      secret: "on",
    });
    expect(statuses()).toContain(OTHER_UNIT_WARNING);
    expect((screen.getByRole("button", { name: "Save entry" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("does not warn when a unit entry names only its own unit", () => {
    renderForm({
      title: "Key box",
      body: "Apartment 1A: code 5813.",
      applies_to: UNITS[0]?.id ?? "",
      secret: "on",
    });
    expect(statuses()).toEqual([]);
  });
});

describe("KbForm dropped lines (issue #175)", () => {
  const LEAK = {
    title: "Key boxes",
    body: "Apartment 1A key box:\n5813\n\nApartment 1B key box:\n6047\nApartment 1A and Apartment 1B share the gate code 5555.",
    applies_to: "",
    secret: "",
  };

  it("lists the lines not copied above the drafts and keeps codes out of the drafts", () => {
    renderForm(LEAK, undefined, true);
    fireEvent.click(screen.getByRole("button", { name: "Split into unit entries" }));
    const section = screen.getByRole("region", { name: "New unit entries" });
    const notice = within(section).getByRole("status");
    expect(notice.textContent).toBe(DROPPED_LINES_NOTICE);
    const firstForm = section.querySelector("form") as HTMLFormElement;
    expect(
      notice.compareDocumentPosition(firstForm) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(section)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Apartment 1A key box:",
      "5813",
      "Apartment 1B key box:",
      "6047",
      "Apartment 1A and Apartment 1B share the gate code 5555.",
    ]);
    for (const form of section.querySelectorAll("form")) {
      expect((form.elements.namedItem("body") as HTMLTextAreaElement).value).toBe("");
    }
  });

  it("copies each unit's non-code line into its draft and lists only the code line", () => {
    renderForm(
      {
        title: "Units",
        body: "Apartment 1A faces the garden.\nApartment 1B faces the street.\nKey boxes: 5813 and 6047.",
        applies_to: "",
        secret: "",
      },
      undefined,
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Split into unit entries" }));
    const section = screen.getByRole("region", { name: "New unit entries" });
    expect(
      [...section.querySelectorAll("form")].map(
        (form) => (form.elements.namedItem("body") as HTMLTextAreaElement).value,
      ),
    ).toEqual(["Apartment 1A faces the garden.", "Apartment 1B faces the street."]);
    expect(
      within(section)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Key boxes: 5813 and 6047."]);
  });
});

describe("KbForm delete the original", () => {
  const EDITED = "2026-12-17T10:00:00+00:00";

  function savedDraft(): void {
    splitAction.mockImplementationOnce(async (prev: FormState) => ({
      status: "saved",
      message: "Saved.",
      round: prev.round + 1,
    }));
  }

  function failedDraft(): void {
    splitAction.mockImplementationOnce(async (prev: FormState) => ({
      status: "error",
      message: "x",
      round: prev.round + 1,
    }));
  }

  function clickSplit(): void {
    fireEvent.click(screen.getByRole("button", { name: "Split into unit entries" }));
  }

  async function saveDraftAt(index: number): Promise<void> {
    const section = screen.getByRole("region", { name: "New unit entries" });
    await act(async () => {
      fireEvent.submit(section.querySelectorAll("form")[index] as HTMLFormElement);
    });
  }

  async function saveBothDrafts(): Promise<void> {
    clickSplit();
    await saveDraftAt(0);
    await saveDraftAt(1);
  }

  function expectNoOffer(): void {
    expect(statuses()).not.toContain(DELETE_ORIGINAL_NOTICE);
    expect(screen.queryByRole("button", { name: "Delete original entry" })).toBeNull();
  }

  it("offers to delete the original only once every draft is saved", async () => {
    savedDraft();
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    clickSplit();
    expectNoOffer();
    await saveDraftAt(0);
    expectNoOffer();
    await saveDraftAt(1);
    expect(statuses()).toContain(DELETE_ORIGINAL_NOTICE);
    expect(screen.getByRole("button", { name: "Delete original entry" })).toBeTruthy();
  });

  it("shows the notice without a button when there is no delete action", async () => {
    savedDraft();
    savedDraft();
    renderForm(MIXED, EDITED, true);
    await saveBothDrafts();
    expect(statuses()).toContain(DELETE_ORIGINAL_NOTICE);
    expect(screen.queryByRole("button", { name: "Delete original entry" })).toBeNull();
  });

  it("shows no notice on a new entry", async () => {
    savedDraft();
    savedDraft();
    renderForm(MIXED, undefined, true, true);
    await saveBothDrafts();
    expectNoOffer();
  });

  it("does not count a failed save", async () => {
    failedDraft();
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    await saveBothDrafts();
    expectNoOffer();
  });

  function deleteEntryButton(): HTMLElement | null {
    return screen.queryByRole("button", { name: "Delete entry" });
  }

  function discardButtons(): HTMLElement[] {
    return screen.queryAllByRole("button", { name: "Discard this draft" });
  }

  it("hides Delete entry while a split has unsaved drafts", async () => {
    savedDraft();
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    expect(deleteEntryButton()).toBeTruthy();
    clickSplit();
    expect(deleteEntryButton()).toBeNull();
    await saveDraftAt(0);
    expect(deleteEntryButton()).toBeNull();
    await saveDraftAt(1);
    expect(screen.getByRole("button", { name: "Delete original entry" })).toBeTruthy();
    expect(deleteEntryButton()).toBeNull();
  });

  it("shows a Discard this draft button per unsaved draft", async () => {
    savedDraft();
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    clickSplit();
    expect(discardButtons()).toHaveLength(2);
    await saveDraftAt(0);
    expect(discardButtons()).toHaveLength(1);
    await saveDraftAt(1);
    expect(discardButtons()).toHaveLength(0);
  });

  it("offers to delete once the remaining drafts are saved and an empty one is discarded", async () => {
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    clickSplit();
    await saveDraftAt(0);
    expectNoOffer();
    fireEvent.click(discardButtons()[0] as HTMLElement);
    const section = screen.getByRole("region", { name: "New unit entries" });
    expect(section.querySelectorAll("form")).toHaveLength(1);
    expect(statuses()).toContain(DELETE_ORIGINAL_NOTICE);
    expect(screen.getByRole("button", { name: "Delete original entry" })).toBeTruthy();
  });

  it("does not offer to delete when every draft is discarded", () => {
    renderForm(MIXED, EDITED, true, true);
    clickSplit();
    fireEvent.click(discardButtons()[0] as HTMLElement);
    fireEvent.click(discardButtons()[0] as HTMLElement);
    expect(discardButtons()).toHaveLength(0);
    expectNoOffer();
    expect(deleteEntryButton()).toBeTruthy();
  });

  it("shows no Delete entry without a delete action or on a new entry", () => {
    renderForm(MIXED, EDITED, true);
    expect(deleteEntryButton()).toBeNull();
    cleanup();
    renderForm(MIXED, undefined, true, true);
    expect(deleteEntryButton()).toBeNull();
  });

  function typeIntoDraft(index: number, text: string): void {
    const section = screen.getByRole("region", { name: "New unit entries" });
    const form = section.querySelectorAll("form")[index] as HTMLFormElement;
    const textarea = form.querySelector('textarea[name="body"]') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: text } });
  }

  // The list right after the UNSAVED_CODES_NOTICE status (the dropped lines have a list of their
  // own).
  function missingListed(): string[] {
    const notice = screen.getByText(UNSAVED_CODES_NOTICE).closest('[role="status"]');
    const list = notice?.nextElementSibling as HTMLElement;
    return within(list)
      .queryAllByRole("listitem")
      .map((node) => node.textContent ?? "");
  }

  it("asks before deleting when a code line is in no saved entry", async () => {
    savedDraft();
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    await saveBothDrafts();
    expect(statuses()).not.toContain(UNSAVED_CODES_NOTICE);
    fireEvent.click(screen.getByRole("button", { name: "Delete original entry" }));
    expect(deleteAction).not.toHaveBeenCalled();
    expect(statuses()).toContain(UNSAVED_CODES_NOTICE);
    expect(missingListed()).toEqual(["Apartment 1A: code 5813.", "Apartment 1B: code 6047."]);
    expect(screen.getByText(DELETE_ANYWAY_QUESTION)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete original entry" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(statuses()).not.toContain(UNSAVED_CODES_NOTICE);
    expect(screen.queryByRole("button", { name: "Delete anyway" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete original entry" })).toBeTruthy();
    expect(deleteAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete original entry" }));
    const anyway = screen.getByRole("button", { name: "Delete anyway" });
    await act(async () => {
      fireEvent.submit(anyway.closest("form") as HTMLFormElement);
    });
    expect(deleteAction).toHaveBeenCalledTimes(1);
  });

  it("lists only the code lines missing from saved entries", async () => {
    savedDraft();
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    clickSplit();
    typeIntoDraft(0, "apartment  1A:   CODE 5813.");
    await saveDraftAt(0);
    await saveDraftAt(1);
    fireEvent.click(screen.getByRole("button", { name: "Delete original entry" }));
    expect(missingListed()).toEqual(["Apartment 1B: code 6047."]);
  });

  it("deletes directly when every code line is in a saved entry", async () => {
    savedDraft();
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    clickSplit();
    typeIntoDraft(0, "Apartment 1A: code 5813.");
    typeIntoDraft(1, "Apartment 1B: code 6047.");
    await saveDraftAt(0);
    await saveDraftAt(1);
    const button = screen.getByRole("button", { name: "Delete original entry" });
    await act(async () => {
      fireEvent.submit(button.closest("form") as HTMLFormElement);
    });
    expect(deleteAction).toHaveBeenCalledTimes(1);
    expect(statuses()).not.toContain(UNSAVED_CODES_NOTICE);
  });

  it("counts a discarded draft's code as missing", async () => {
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    clickSplit();
    typeIntoDraft(0, "Apartment 1A: code 5813.");
    await saveDraftAt(0);
    fireEvent.click(discardButtons()[0] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Delete original entry" }));
    expect(deleteAction).not.toHaveBeenCalled();
    expect(missingListed()).toEqual(["Apartment 1B: code 6047."]);
  });

  it("hides Split into unit entries while a split is open", async () => {
    savedDraft();
    renderForm(MIXED, EDITED, true, true);
    const splitButton = (): HTMLElement | null =>
      screen.queryByRole("button", { name: "Split into unit entries" });
    clickSplit();
    expect(splitButton()).toBeNull();
    await saveDraftAt(0);
    expect(splitButton()).toBeNull();
    expect(discardButtons()).toHaveLength(1);
    cleanup();
    renderForm(MIXED, EDITED, true, true);
    clickSplit();
    fireEvent.click(discardButtons()[0] as HTMLElement);
    fireEvent.click(discardButtons()[0] as HTMLElement);
    expect(splitButton()).toBeTruthy();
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
    chooseOption(screen.getByRole("combobox", { name: /Applies to/ }), UNITS[1]?.id ?? "");
    expect(statuses()).not.toContain(TICKED_SHARED_NOTICE);
  });
});

function secretBox(): HTMLElement {
  return screen.getByRole("checkbox", { name: /Contains codes or passwords/ });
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
    expect(isTicked(secretBox())).toBe(true);
    cleanup();
    renderForm({ ...MIXED, body: "Bins are in the courtyard.", secret: "" });
    expect(isTicked(secretBox())).toBe(false);
  });

  it("shows a stored unticked entry unticked on edit, even when its text has codes", () => {
    renderForm({ ...MIXED, secret: "" }, "2026-12-17T10:00:00+00:00");
    expect(isTicked(secretBox())).toBe(false);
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
    expect(isTicked(secretBox())).toBe(false);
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
    expect(isTicked(secretBox())).toBe(true);
    fireEvent.click(secretBox());
    expect(await submittedSecret()).toBeNull();
    expect(isTicked(secretBox())).toBe(false);
  });

  it("ticks a new unit entry itself while typing codes and submits secret=on", async () => {
    renderForm({ title: "Key box", body: "", applies_to: UNITS[0]?.id ?? "", secret: "" });
    expect(isTicked(secretBox())).toBe(false);
    typeBody("Code 5813.");
    expect(isTicked(secretBox())).toBe(true);
    expect(await submittedSecret()).toBe("on");
  });

  it("does not tick a new whole-property entry with codes (a shared front door code)", async () => {
    renderForm({ title: "Front door", body: "", applies_to: "", secret: "" });
    typeBody("The front door code is 4471.");
    expect(isTicked(secretBox())).toBe(false);
    expect(await submittedSecret()).toBeNull();
  });

  it("keeps the host's untick while they type more codes", async () => {
    renderForm({ title: "Key box", body: "", applies_to: UNITS[0]?.id ?? "", secret: "" });
    typeBody("Code 5813.");
    fireEvent.click(secretBox());
    expect(isTicked(secretBox())).toBe(false);
    typeBody("Code 5813. Safe 7239.");
    expect(isTicked(secretBox())).toBe(false);
    expect(await submittedSecret()).toBeNull();
  });
});

describe("KbForm analytics", () => {
  const plain = { title: "Wifi", body: "In the hall.", applies_to: "" };

  async function saveWith(status: "saved" | "error"): Promise<void> {
    action.mockImplementationOnce(async (prev: FormState) => ({ ...prev, status }));
    renderForm(plain, "v1");
    await act(async () => {
      fireEvent.submit(document.querySelector("form") as HTMLFormElement);
    });
  }

  it("counts a saved update once, without its content", async () => {
    await saveWith("saved");
    expect(capture.mock.calls).toEqual([["kb_entry_saved"]]);
  });

  it("counts nothing when the save fails", async () => {
    await saveWith("error");
    expect(action).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
  });

  it("counts a saved split draft once", async () => {
    splitAction.mockImplementationOnce(async (prev: FormState) => ({ ...prev, status: "saved" }));
    renderForm(MIXED, "v1", true);
    fireEvent.click(screen.getByRole("button", { name: "Split into unit entries" }));
    const section = screen.getByRole("region", { name: "New unit entries" });
    await act(async () => {
      fireEvent.submit(section.querySelector("form") as HTMLFormElement);
    });
    expect(capture.mock.calls).toEqual([["kb_entry_saved"]]);
  });
});
