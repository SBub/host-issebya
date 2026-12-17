import { fireEvent, screen } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormState } from "@/lib/form-state";
import { TICKED_SHARED_NOTICE, wholePropertyCodesWarning } from "@/lib/kb-warnings";

// The inbox FAQ applies to the conversation's unit by default, and its "Contains codes or
// passwords" box is ticked while the FAQ answer looks like codes and applies to the unit; the
// host's click wins, and a whole-property FAQ is never pre-ticked (issue #167). An unticked
// whole-property FAQ whose answer looks like codes shows a warning that every unit's guests get it,
// without blocking the send (issue #175).

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { AnswerForm } = await import("@/app/dashboard/inbox/answer-form");

const UNIT = { id: "00000000-0000-0000-0002-00000000001a", name: "Garden" };

const action = vi.fn(async (prev: FormState, _formData: FormData) => prev);

afterEach(() => {
  cleanup();
  action.mockClear();
});

function renderForm(unit: { id: string; name: string } | null = UNIT): void {
  render(<AnswerForm action={action} question="What is the key box code?" unit={unit} />);
}

function scope(): HTMLSelectElement {
  return screen.getByRole("combobox", { name: /Applies to/ }) as HTMLSelectElement;
}

function secretBox(): HTMLInputElement {
  return screen.getByRole("checkbox", { name: /Contains codes or passwords/ }) as HTMLInputElement;
}

function typeAnswer(value: string): void {
  const answer = document.querySelector('textarea[name="answer"]');
  if (!answer) throw new Error("no answer field");
  fireEvent.change(answer, { target: { value } });
}

async function submit(): Promise<FormData> {
  const form = document.querySelector("form");
  if (!form) throw new Error("no form");
  await act(async () => {
    fireEvent.submit(form);
  });
  const formData = action.mock.calls.at(-1)?.[1];
  if (!formData) throw new Error("no submit");
  return formData;
}

describe("AnswerForm FAQ scope", () => {
  it("applies to the conversation's unit by default", () => {
    renderForm();
    expect(scope().value).toBe(UNIT.id);
  });

  it("applies to the whole property when the conversation has no unit", () => {
    renderForm(null);
    expect(scope().value).toBe("property");
  });
});

describe("AnswerForm secret box", () => {
  it("ticks itself for a code answer and submits faq_secret with the unit scope", async () => {
    renderForm();
    expect(secretBox().checked).toBe(false);
    typeAnswer("Key box code 6047");
    expect(secretBox().checked).toBe(true);
    const formData = await submit();
    expect(formData.get("faq_secret")).toBe("on");
    expect(formData.get("faq_scope")).toBe(UNIT.id);
  });

  it("stays unticked for plain text", async () => {
    renderForm();
    typeAnswer("Yes, there is a pool.");
    expect(secretBox().checked).toBe(false);
    expect((await submit()).get("faq_secret")).toBeNull();
  });

  it("keeps the host's untick while they type more codes", async () => {
    renderForm();
    typeAnswer("Key box code 6047");
    fireEvent.click(secretBox());
    expect(secretBox().checked).toBe(false);
    typeAnswer("Key box code 6047, safe 7239");
    expect(secretBox().checked).toBe(false);
    expect((await submit()).get("faq_secret")).toBeNull();
  });

  it("is unticked on a whole-property FAQ, and ticking it shows the never-sent notice", () => {
    renderForm();
    typeAnswer("Key box code 6047");
    fireEvent.change(scope(), { target: { value: "property" } });
    expect(secretBox().checked).toBe(false);
    expect(screen.queryByText(TICKED_SHARED_NOTICE)).toBeNull();
    fireEvent.click(secretBox());
    expect(screen.getByRole("status").textContent).toBe(TICKED_SHARED_NOTICE);
  });
});

describe("AnswerForm whole-property code warning (issue #175)", () => {
  const WARNING = wholePropertyCodesWarning("Garden");

  function statuses(): string[] {
    return screen.queryAllByRole("status").map((node) => node.textContent ?? "");
  }

  it("warns about a code answer on the whole property, without blocking the send", async () => {
    renderForm();
    typeAnswer("Key box code 6047");
    fireEvent.change(scope(), { target: { value: "property" } });
    expect(statuses()).toEqual([WARNING]);
    expect(secretBox().checked).toBe(false);
    expect((await submit()).get("faq_scope")).toBe("property");
  });

  it("does not warn about plain text on the whole property", () => {
    renderForm();
    typeAnswer("Breakfast is at 8");
    fireEvent.change(scope(), { target: { value: "property" } });
    expect(statuses()).toEqual([]);
  });

  it("does not warn about a code answer on the unit", () => {
    renderForm();
    typeAnswer("Key box code 6047");
    expect(statuses()).toEqual([]);
  });

  it("shows only the never-sent notice once the box is ticked", () => {
    renderForm();
    typeAnswer("Key box code 6047");
    fireEvent.change(scope(), { target: { value: "property" } });
    fireEvent.click(secretBox());
    expect(statuses()).toEqual([TICKED_SHARED_NOTICE]);
  });

  it("does not warn when the conversation has no unit", () => {
    renderForm(null);
    typeAnswer("Key box code 6047");
    expect(statuses()).toEqual([]);
  });
});
