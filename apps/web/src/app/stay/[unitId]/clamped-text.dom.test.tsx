import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const { ClampedText } = await import("@/app/stay/[unitId]/clamped-text");

const LONG = "Line one\nLine two\nLine three\nLine four\nLine five";

describe("ClampedText", () => {
  afterEach(cleanup);

  it("clamps a long text and toggles Show more / Show less", () => {
    const { container } = render(<ClampedText text={LONG} id="text" />);
    const box = container.querySelector("#text") as HTMLElement;
    const button = screen.getByRole("button", { name: "Show more" });
    expect(box.style.maxHeight).not.toBe("");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe("text");
    expect(box.textContent).toContain("Line five");

    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(box.style.maxHeight).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
  });

  it("has no toggle for a short text", () => {
    render(<ClampedText text="A bright flat by the sea." />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders each line as a paragraph", () => {
    const { container } = render(<ClampedText text={"a\nb"} />);
    expect(Array.from(container.querySelectorAll("p")).map((p) => p.textContent)).toEqual([
      "a",
      "b",
    ]);
  });
});
