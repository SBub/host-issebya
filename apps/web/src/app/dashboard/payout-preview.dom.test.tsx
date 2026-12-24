import { fireEvent, screen } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextFormState, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { chooseOption } from "@/testing/radix";

// The live "Guests see / You receive" line and the "I want to receive" helper (issue #263).

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", () => ({ capture }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { UnitForm } = await import("@/app/dashboard/unit-form");
const { PricePeriodForm } = await import("@/app/dashboard/units/[unitId]/prices/price-period-form");

afterEach(() => {
  cleanup();
  capture.mockClear();
});

const initial: RawValues = {
  name: "Loft",
  type: "apartment",
  description: "",
  max_guests: "4",
  nightly_price: "108",
  currency: "EUR",
  check_in_time: "",
  check_out_time: "",
  amenities: "",
  house_rules: "",
  chat_enabled: "",
};

const LINE_108 =
  "Guests see €108.00 per night · You receive €97.20 per night after the 10% platform fee.";

function savingAction() {
  return vi.fn(async (prev: FormState, _formData: FormData) =>
    nextFormState(prev, { status: "saved" }),
  );
}

function renderUnitForm({ feeBps = 1000, action = savingAction() } = {}) {
  render(
    <UnitForm action={action} initial={initial} submitLabel="Save" feeBps={feeBps} plan="pro" />,
    {
      wrapper: Theme,
    },
  );
  return action;
}

const price = () => screen.getByLabelText<HTMLInputElement>("Nightly price");
const receive = () => screen.getByLabelText<HTMLInputElement>("I want to receive (optional)");
const line = () => screen.queryByText(/^Guests see/)?.textContent ?? null;

function type(input: HTMLInputElement, value: string): void {
  fireEvent.change(input, { target: { value } });
}

async function submit(): Promise<void> {
  const form = document.querySelector("form");
  if (!form) throw new Error("no form");
  await act(async () => {
    fireEvent.submit(form);
  });
}

describe("unit form", () => {
  it("updates the line as the host types and hides it without a price", () => {
    renderUnitForm();
    expect(line()).toBe(LINE_108);
    const lineId = price().getAttribute("aria-describedby");
    expect(document.getElementById(lineId ?? "")?.textContent).toBe(LINE_108);

    type(price(), "120");
    expect(line()).toBe(
      "Guests see €120.00 per night · You receive €108.00 per night after the 10% platform fee.",
    );

    type(price(), "");
    expect(line()).toBeNull();
    expect(price().hasAttribute("aria-describedby")).toBe(false);
  });

  it("follows the chosen currency", () => {
    renderUnitForm();
    chooseOption(screen.getByRole("combobox", { name: /Currency/ }), "GBP");
    expect(line()).toBe(
      "Guests see £108.00 per night · You receive £97.20 per night after the 10% platform fee.",
    );
  });

  it("uses the rate it is given", () => {
    renderUnitForm({ feeBps: 1250 });
    expect(line()).toBe(
      "Guests see €108.00 per night · You receive €94.50 per night after the 12.5% platform fee.",
    );
  });

  it("suggests a price for the amount to receive and fills it in without saving", () => {
    const action = renderUnitForm();
    expect(screen.queryByRole("button", { name: "Use this price" })).toBeNull();
    type(receive(), "100");
    expect(screen.getByText("Set your price to €111.11 to receive €100.00 per night")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Use this price" }));
    expect(price().value).toBe("111.11");
    expect(line()).toBe(
      "Guests see €111.11 per night · You receive €100.00 per night after the 10% platform fee.",
    );
    expect(action).not.toHaveBeenCalled();
  });

  it("counts the first valid amount once, never the amount itself", () => {
    renderUnitForm();
    type(receive(), "abc");
    type(price(), "120");
    expect(capture).not.toHaveBeenCalled();
    type(receive(), "100");
    type(receive(), "110");
    expect(capture.mock.calls).toEqual([["price_preview_used"]]);
  });

  it("offers no price when none pays the amount", () => {
    renderUnitForm();
    type(receive(), "95000");
    expect(screen.getByText("No price up to €100,000.00 per night pays that much.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use this price" })).toBeNull();
  });

  it("does not submit on Enter in the amount to receive", () => {
    renderUnitForm();
    // fireEvent returns false when the default action was prevented.
    expect(fireEvent.keyDown(receive(), { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(receive(), { key: "1" })).toBe(true);
  });

  it("submits the filled price and never the amount to receive", async () => {
    const action = renderUnitForm();
    type(receive(), "100");
    fireEvent.click(screen.getByRole("button", { name: "Use this price" }));
    await submit();

    expect(action).toHaveBeenCalledTimes(1);
    const formData = action.mock.calls[0][1];
    expect(formData.get("nightly_price")).toBe("111.11");
    expect([...formData.keys()].sort()).toEqual(
      Object.keys(initial)
        .filter((name) => name !== "chat_enabled")
        .sort(),
    );
    expect([...formData.values()]).not.toContain("100");
  });

  it("matches the restored price after an error", async () => {
    const action = vi.fn(async (prev: FormState, _formData: FormData) =>
      nextFormState(prev, {
        status: "error",
        message: "No.",
        values: { ...initial, nightly_price: "50" },
      }),
    );
    renderUnitForm({ action });
    type(price(), "70");
    await submit();
    expect(price().value).toBe("50");
    expect(line()).toBe(
      "Guests see €50.00 per night · You receive €45.00 per night after the 10% platform fee.",
    );
  });
});

describe("seasonal price form", () => {
  it("shows the line in the unit's currency once a price is typed", () => {
    render(
      <PricePeriodForm action={savingAction()} submitLabel="Add" currency="USD" feeBps={1000} />,
      { wrapper: Theme },
    );
    expect(line()).toBeNull();
    type(price(), "108");
    expect(line()).toBe(
      "Guests see $108.00 per night · You receive $97.20 per night after the 10% platform fee.",
    );
    expect(screen.queryByLabelText(/I want to receive/)).toBeNull();
  });
});
