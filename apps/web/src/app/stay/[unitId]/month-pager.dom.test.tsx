import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildBusyMonths } from "@/lib/busy-calendar";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const { MonthPager } = await import("@/app/stay/[unitId]/month-pager");

const MONTHS = buildBusyMonths("2026-12-16", ["2027-01-10"]);

function captions(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("caption")).map((caption) => caption.textContent!);
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

describe("MonthPager", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows two months and pages between the current and the last loaded month", () => {
    const { container } = render(<MonthPager months={MONTHS} />);
    expect(captions(container)).toEqual(["December 2026", "January 2027"]);
    expect(button("Previous month").disabled).toBe(true);
    expect(button("Next month").disabled).toBe(false);
    const busy = container.querySelector('[data-busy="true"]');
    expect(busy?.getAttribute("aria-label")).toBe("2027-01-10 busy");
    expect(busy?.querySelector("s")?.textContent).toBe("10");

    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(button("Next month"));
    }
    expect(captions(container)).toEqual(["April 2027", "May 2027"]);
    expect(button("Next month").disabled).toBe(true);

    fireEvent.click(button("Previous month"));
    expect(captions(container)).toEqual(["March 2027", "April 2027"]);
    expect(button("Previous month").disabled).toBe(false);
  });

  it("shows one month at phone width", () => {
    vi.stubGlobal(
      "matchMedia",
      () =>
        ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    const { container } = render(<MonthPager months={MONTHS} />);
    expect(captions(container)).toEqual(["December 2026"]);
    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(button("Next month"));
    }
    expect(captions(container)).toEqual(["April 2027"]);
    expect(button("Next month").disabled).toBe(false);
    fireEvent.click(button("Next month"));
    expect(captions(container)).toEqual(["May 2027"]);
    expect(button("Next month").disabled).toBe(true);
  });
});
