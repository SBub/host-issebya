import { Theme } from "@radix-ui/themes";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseOption, optionValues } from "@/testing/radix";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { BookingCard } = await import("@/app/stay/[unitId]/booking-card");

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

function renderCard() {
  return render(
    <Theme>
      <BookingCard
        unitId={UNIT_ID}
        today="2026-12-16"
        maxGuests={4}
        priceText="€120.50 per night"
      />
    </Theme>,
  );
}

function dateInput(label: string): HTMLInputElement {
  return screen.getByLabelText(label) as HTMLInputElement;
}

describe("BookingCard", () => {
  beforeEach(() => {
    push.mockClear();
  });
  afterEach(cleanup);

  it("offers 1 to max guests and dates from today", () => {
    renderCard();
    expect(screen.getByText("€120.50 per night")).toBeTruthy();
    expect(optionValues(screen.getByRole("combobox"))).toEqual(["1", "2", "3", "4"]);
    expect(dateInput("Check-in").min).toBe("2026-12-16");
    expect(dateInput("Checkout").min).toBe("2026-12-17");
    fireEvent.change(dateInput("Check-in"), { target: { value: "2026-12-22" } });
    expect(dateInput("Checkout").min).toBe("2026-12-23");
  });

  it("goes to the booking page with the stay", () => {
    renderCard();
    fireEvent.change(dateInput("Check-in"), { target: { value: "2026-12-22" } });
    fireEvent.change(dateInput("Checkout"), { target: { value: "2026-12-25" } });
    chooseOption(screen.getByRole("combobox"), "2");
    fireEvent.click(screen.getByRole("button", { name: "Check availability" }));
    expect(push).toHaveBeenCalledWith(`/book/${UNIT_ID}?from=2026-12-22&to=2026-12-25&guests=2`);
  });

  it("clears a checkout that is no longer after check-in and goes nowhere", () => {
    renderCard();
    fireEvent.change(dateInput("Checkout"), { target: { value: "2026-12-20" } });
    fireEvent.change(dateInput("Check-in"), { target: { value: "2026-12-22" } });
    expect(dateInput("Checkout").value).toBe("");
    fireEvent.submit(screen.getByRole("button", { name: "Check availability" }).closest("form")!);
    expect(push).not.toHaveBeenCalled();
  });
});
