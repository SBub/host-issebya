import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALENDAR_GAVE_UP_TEXT } from "@/lib/bookings";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { CalendarRecheck, RECHECK_INTERVAL_MS, RECHECK_LIMIT } =
  await import("@/app/book/[unitId]/calendar-recheck");

describe("CalendarRecheck", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    refresh.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("refreshes every 10 seconds 12 times, then gives up with a sentence", () => {
    render(<CalendarRecheck />);
    expect(RECHECK_INTERVAL_MS).toBe(10_000);
    expect(RECHECK_LIMIT).toBe(12);
    act(() => {
      vi.advanceTimersByTime(9_999);
    });
    expect(refresh).not.toHaveBeenCalled();
    for (let i = 0; i < 12; i += 1) {
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
    }
    expect(refresh).toHaveBeenCalledTimes(12);
    expect(screen.getByRole("status").textContent).toBe(CALENDAR_GAVE_UP_TEXT);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(refresh).toHaveBeenCalledTimes(12);
  });
});
