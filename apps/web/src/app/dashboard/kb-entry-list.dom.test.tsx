import { fireEvent, screen, within } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, describe, expect, it, vi } from "vitest";

const confirmKbAction = vi.hoisted(() => vi.fn(async (_kbId: string) => undefined));
const deleteKbAction = vi.hoisted(() => vi.fn(async (_kbId: string) => undefined));
vi.mock("@/app/dashboard/kb/actions", () => ({ confirmKbAction, deleteKbAction }));

const { KbEntryList } = await import("@/app/dashboard/kb-entry-list");

afterEach(() => {
  cleanup();
  confirmKbAction.mockClear();
  deleteKbAction.mockClear();
});

function entry(id: string, title: string, reviewDue: boolean) {
  return {
    id,
    title,
    place: "Whole property",
    confirmedAt: "2026-03-14T10:00:00+00:00",
    reviewDue,
  };
}

const PARKING = entry("k1", "Parking", true);
const CHECK_IN = entry("k2", "Check-in", true);
const TOWELS = entry("k3", "Towels", true);
const WIFI = entry("k4", "Wi-Fi", false);

function renderList(entries: ReturnType<typeof entry>[], canDelete = false) {
  render(<KbEntryList entries={entries} canDelete={canDelete} />, { wrapper: Theme });
}

function row(title: string) {
  const item = screen.getByRole("link", { name: title }).closest("li");
  if (!item) {
    throw new Error(`no row for ${title}`);
  }
  return within(item);
}

describe("KbEntryList", () => {
  it("marks only the entries due for review, with the date and the count", () => {
    renderList([PARKING, CHECK_IN, TOWELS, WIFI]);
    expect(screen.getByText("3 entries to review")).toBeTruthy();
    expect(row("Parking").getByText("To review")).toBeTruthy();
    expect(row("Parking").getByText("Last confirmed 14 March 2026")).toBeTruthy();
    expect(row("Wi-Fi").queryByText("To review")).toBeNull();
    expect(row("Wi-Fi").queryByText(/Last confirmed/)).toBeNull();
    expect(row("Wi-Fi").queryByRole("button", { name: /Still true/ })).toBeNull();
  });

  it("counts one entry in the singular and shows no count at zero", () => {
    renderList([PARKING, WIFI]);
    expect(screen.getByText("1 entry to review")).toBeTruthy();
    cleanup();
    renderList([WIFI]);
    expect(screen.queryByText(/to review/i)).toBeNull();
  });

  it("confirms the entry whose button is clicked", async () => {
    renderList([PARKING, CHECK_IN, WIFI]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Still true: Check-in" }));
    });
    expect(confirmKbAction).toHaveBeenCalledTimes(1);
    expect(confirmKbAction.mock.calls[0]?.[0]).toBe("k2");
    expect(deleteKbAction).not.toHaveBeenCalled();
  });

  it("links Edit to the entry, due or not, and shows Delete only when allowed", () => {
    renderList([PARKING, WIFI]);
    expect(screen.getByRole("link", { name: "Edit: Parking" }).getAttribute("href")).toBe(
      "/dashboard/kb/k1",
    );
    expect(screen.getByRole("link", { name: "Edit: Wi-Fi" }).getAttribute("href")).toBe(
      "/dashboard/kb/k4",
    );
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    cleanup();
    renderList([PARKING, WIFI], true);
    expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(2);
  });
});
