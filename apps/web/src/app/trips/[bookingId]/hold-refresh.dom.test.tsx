import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { HoldRefresh, HOLD_REFRESH_MS } = await import("@/app/trips/[bookingId]/hold-refresh");

describe("HoldRefresh", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    refresh.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("refreshes every 5 seconds and stops on unmount", () => {
    const { unmount } = render(<HoldRefresh />);
    expect(HOLD_REFRESH_MS).toBe(5_000);
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(refresh).toHaveBeenCalledTimes(3);
    unmount();
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});
