import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportLink } from "@/app/dashboard/units/[unitId]/calendars/export-link";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const URL = `https://app.test/ical/${"a".repeat(48)}.ics`;

function mockClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

describe("ExportLink", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the link read-only", () => {
    render(<ExportLink url={URL} />);
    const input = screen.getByLabelText("Export link for other platforms") as HTMLInputElement;
    expect(input.value).toBe(URL);
    expect(input.readOnly).toBe(true);
  });

  it("copies the link and says so", async () => {
    const writeText = vi.fn(async () => {});
    mockClipboard(writeText);
    render(<ExportLink url={URL} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(URL);
  });

  it("shows the fallback text when the copy fails", async () => {
    mockClipboard(async () => {
      throw new Error("denied");
    });
    render(<ExportLink url={URL} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Copy failed, select the link and copy it")).toBeTruthy();
  });
});
