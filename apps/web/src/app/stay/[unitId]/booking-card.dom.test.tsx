import { Theme } from "@radix-ui/themes";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildBusyMonths } from "@/lib/busy-calendar";
import { chooseOption, optionValues } from "@/testing/radix";

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", () => ({ capture }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { BookingCard } = await import("@/app/stay/[unitId]/booking-card");

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const TODAY = "2026-12-16";
const BUSY = ["2026-12-24", "2026-12-25"];

function renderCard() {
  return render(
    <Theme>
      <BookingCard
        unitId={UNIT_ID}
        today={TODAY}
        maxGuests={4}
        priceText="€120.50 per night"
        months={buildBusyMonths(TODAY, BUSY)}
        busyDays={BUSY}
      />
    </Theme>,
  );
}

function day(label: string): HTMLButtonElement {
  return screen.getByRole("button", {
    name: (name) => name.startsWith(label),
  }) as HTMLButtonElement;
}

function openPicker() {
  fireEvent.click(screen.getByRole("button", { name: "Choose dates" }));
}

describe("BookingCard", () => {
  beforeEach(() => {
    push.mockClear();
    capture.mockClear();
  });
  afterEach(cleanup);

  it("offers 1 to max guests and starts without dates", () => {
    renderCard();
    expect(screen.getByText("€120.50 per night")).toBeTruthy();
    expect(optionValues(screen.getByRole("combobox"))).toEqual(["1", "2", "3", "4"]);
    expect(
      (screen.getByRole("button", { name: "Check availability" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("disables past and busy days, and checkouts past a taken night", () => {
    renderCard();
    openPicker();
    expect(day("Tue, 15 Dec 2026").disabled).toBe(true);
    expect(day("Thu, 24 Dec 2026").disabled).toBe(true);
    fireEvent.click(day("Tue, 22 Dec 2026"));
    expect(day("Thu, 24 Dec 2026").disabled).toBe(false);
    expect(day("Sat, 26 Dec 2026").disabled).toBe(false);
  });

  it("goes to the booking page with the picked stay", () => {
    renderCard();
    openPicker();
    fireEvent.click(day("Tue, 22 Dec 2026"));
    expect(capture).not.toHaveBeenCalled();
    fireEvent.click(day("Thu, 24 Dec 2026"));
    expect(capture.mock.calls).toEqual([["dates_selected", { unit_id: UNIT_ID, nights: 2 }]]);
    chooseOption(screen.getByRole("combobox"), "2");
    fireEvent.click(screen.getByRole("button", { name: "Check availability" }));
    expect(push).toHaveBeenCalledWith(`/book/${UNIT_ID}?from=2026-12-22&to=2026-12-24&guests=2`);
  });
});
