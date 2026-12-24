import { Theme } from "@radix-ui/themes";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicPhoto } from "@/lib/unit-photos";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} />
  ),
}));

const { PhotoGrid } = await import("@/app/stay/[unitId]/photo-grid");

function photos(count: number): PublicPhoto[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `photo-${i + 1}`,
    url: `https://abc.supabase.co/storage/v1/object/public/unit-photos/p${i + 1}.jpg`,
    alt: `Photo ${i + 1}`,
    unoptimized: false,
  }));
}

function renderGrid(count: number) {
  return render(
    <Theme>
      <PhotoGrid photos={photos(count)} />
    </Theme>,
  );
}

const section = () => screen.queryByRole("region", { name: "Photos" });

describe("PhotoGrid", () => {
  afterEach(cleanup);

  it("renders nothing without photos", () => {
    renderGrid(0);
    expect(section()).toBeNull();
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  it("shows a single photo without Show all photos", () => {
    renderGrid(1);
    expect(within(section()!).getAllByRole("img")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Show all photos" })).toBeNull();
  });

  it("shows three photos and the Show all photos button", () => {
    renderGrid(3);
    expect(
      within(section()!)
        .getAllByRole("img")
        .map((img) => img.getAttribute("alt")),
    ).toEqual(["Photo 1", "Photo 2", "Photo 3"]);
    expect(screen.getByRole("button", { name: "Show all photos" })).toBeTruthy();
  });

  it("shows five of seven in the grid and all seven in the dialog", async () => {
    renderGrid(7);
    expect(within(section()!).getAllByRole("img")).toHaveLength(5);
    expect(screen.queryByAltText("Photo 6")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all photos" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("All photos")).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole("img")
        .map((img) => img.getAttribute("alt")),
    ).toEqual(Array.from({ length: 7 }, (_, i) => `Photo ${i + 1}`));
  });
});
