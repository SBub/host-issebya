import { cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", () => ({ capture }));

const { CaptureOnMount } = await import("@/app/analytics/capture-on-mount");

afterEach(() => {
  cleanup();
  capture.mockClear();
  window.history.replaceState(null, "", "/");
});

describe("CaptureOnMount", () => {
  it("captures once per mount, in Strict Mode and across renders", () => {
    const element = (
      <StrictMode>
        <CaptureOnMount event="unit_viewed" properties={{ unit_id: "u1" }} />
      </StrictMode>
    );
    const { container, rerender } = render(element);
    rerender(element);
    expect(capture.mock.calls).toEqual([["unit_viewed", { unit_id: "u1" }]]);
    expect(container.innerHTML).toBe("");
  });

  it("captures again when its key changes", () => {
    const at = (available: boolean) => (
      <CaptureOnMount
        key={String(available)}
        event="availability_checked"
        properties={{ unit_id: "u1", available }}
      />
    );
    const { rerender } = render(at(false));
    rerender(at(false));
    rerender(at(true));
    expect(capture.mock.calls.map(([, properties]) => properties.available)).toEqual([false, true]);
  });

  it("removes only its own parameter from the address", () => {
    window.history.replaceState(null, "", "/dashboard/units/u1?created=1&tab=2#photos");
    render(<CaptureOnMount event="unit_created" clearParam="created" />);
    expect(capture.mock.calls).toEqual([["unit_created"]]);
    expect(window.location.href).toMatch(/\/dashboard\/units\/u1\?tab=2#photos$/);
  });
});
