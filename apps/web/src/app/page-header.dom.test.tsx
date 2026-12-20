import { screen } from "@testing-library/dom";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

// PageHeader is the shared page title (issue #244): an h1, plus a description only when given.

const { PageHeader } = await import("@/app/page-header");

afterEach(cleanup);

describe("PageHeader", () => {
  it("renders the title as the level-1 heading", () => {
    render(<PageHeader title="Log in" />);
    expect(screen.getByRole("heading", { level: 1, name: "Log in" })).toBeTruthy();
  });

  it("shows the description only when given", () => {
    const { rerender } = render(<PageHeader title="Home" />);
    expect(screen.queryByText("A short description.")).toBeNull();
    rerender(<PageHeader title="Home" description="A short description." />);
    expect(screen.getByText("A short description.")).toBeTruthy();
  });
});
