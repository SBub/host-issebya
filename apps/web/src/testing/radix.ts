import { fireEvent } from "@testing-library/dom";

// Test-only helpers for Radix controls in jsdom. Never imported from app code.
//
// A Radix Checkbox is a button with aria-checked, not a native input, so it has no `.checked`.
export function isTicked(checkbox: HTMLElement): boolean {
  return checkbox.getAttribute("aria-checked") === "true";
}

// A Radix Select renders its trigger (role combobox) next to a hidden native select, Radix's own
// form bubble, which holds the options and updates the Radix value on change. Every value there
// is the real option value, except the internal empty-option value of FormSelect
// (src/app/dashboard/form-select.tsx), which stands in for an option whose real value is "".
function hiddenSelect(trigger: HTMLElement): HTMLSelectElement {
  const select = trigger.parentElement?.querySelector("select");
  if (!select) {
    throw new Error("No hidden select next to this Radix Select trigger");
  }
  return select;
}

export function chooseOption(trigger: HTMLElement, value: string): void {
  fireEvent.change(hiddenSelect(trigger), { target: { value } });
}

export function optionValues(trigger: HTMLElement): string[] {
  return Array.from(hiddenSelect(trigger).options).map((option) => option.value);
}
