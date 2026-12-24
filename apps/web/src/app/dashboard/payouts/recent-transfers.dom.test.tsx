import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecentTransfers } from "@/app/dashboard/payouts/recent-transfers";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const NOTE = "Stripe sends the money to your bank on its own schedule.";

describe("RecentTransfers", () => {
  afterEach(() => {
    cleanup();
  });

  it("says when nothing was paid out yet", () => {
    render(<RecentTransfers rows={[]} />);
    expect(screen.getByRole("heading", { name: "Recent payouts" })).toBeTruthy();
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.getByText("No payouts yet.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("lists a transfer with the stay, the amount and the day it was sent", () => {
    render(
      <RecentTransfers
        rows={[
          {
            booking_id: "00000000-0000-0000-000b-0000000000a1",
            unit_name: "Unit A",
            start_date: "2027-01-05",
            end_date: "2027-01-07",
            transfer_amount_cents: 36002,
            currency: "EUR",
            transferred_at: "2027-01-07T09:17:00+00:00",
          },
        ]}
      />,
    );
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.queryByText("No payouts yet.")).toBeNull();
    const cells = screen.getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells).toEqual([
      "Unit A, Tue, 5 Jan 2027 to Thu, 7 Jan 2027",
      "€360.02",
      "Thu, 7 Jan 2027",
    ]);
  });
});
