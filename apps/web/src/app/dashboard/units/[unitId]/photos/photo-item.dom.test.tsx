import { Theme } from "@radix-ui/themes";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHOTO_DELETE_CONFIRM_TEXT } from "@/lib/unit-photos";

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const PHOTO_ID = "00000000-0000-0000-00f0-000000000001";

const mocks = vi.hoisted(() => ({
  moveUnitPhotoAction: vi.fn(),
  deleteUnitPhotoAction: vi.fn(),
  updateUnitPhotoAltAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} />
  ),
}));
vi.mock("@/app/dashboard/units/[unitId]/photos/actions", () => mocks);

const { PhotoItem } = await import("@/app/dashboard/units/[unitId]/photos/photo-item");

function renderItem(index: number, canMoveUp: boolean, canMoveDown: boolean) {
  return render(
    <Theme>
      <PhotoItem
        unitId={UNIT_ID}
        photo={{ id: PHOTO_ID, url: "https://x.test/a.jpg", alt_text: null, unoptimized: false }}
        index={index}
        canMoveUp={canMoveUp}
        canMoveDown={canMoveDown}
      />
    </Theme>,
  );
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("PhotoItem", () => {
  beforeEach(() => {
    mocks.moveUnitPhotoAction.mockReset().mockResolvedValue({ ok: true });
    mocks.deleteUnitPhotoAction.mockReset().mockResolvedValue({ ok: true });
  });
  afterEach(cleanup);

  it("marks the cover and disables Move up on it", () => {
    renderItem(0, false, true);
    expect(screen.getByText("Cover")).toBeTruthy();
    expect(screen.getByAltText("Photo 1")).toBeTruthy();
    expect(button("Move up").disabled).toBe(true);
    expect(button("Move down").disabled).toBe(false);
  });

  it("disables Move down on the last photo and has no cover badge", () => {
    renderItem(2, true, false);
    expect(screen.queryByText("Cover")).toBeNull();
    expect(button("Move up").disabled).toBe(false);
    expect(button("Move down").disabled).toBe(true);
  });

  it("moves a photo", async () => {
    renderItem(1, true, true);
    fireEvent.click(button("Move up"));
    await waitFor(() =>
      expect(mocks.moveUnitPhotoAction).toHaveBeenCalledWith(UNIT_ID, PHOTO_ID, "up"),
    );
  });

  it("shows a refused move in a red callout", async () => {
    mocks.moveUnitPhotoAction.mockResolvedValue({ ok: false, message: "Not found." });
    renderItem(1, true, true);
    fireEvent.click(button("Move down"));
    expect((await screen.findByRole("alert")).textContent).toContain("Not found.");
  });

  it("asks for confirmation before deleting", async () => {
    renderItem(1, true, true);
    fireEvent.click(button("Delete"));
    expect(await screen.findByText(PHOTO_DELETE_CONFIRM_TEXT)).toBeTruthy();
    expect(mocks.deleteUnitPhotoAction).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    const confirm = Array.from(dialog.querySelectorAll("button")).find(
      (element) => element.textContent === "Delete",
    );
    fireEvent.click(confirm!);
    await waitFor(() =>
      expect(mocks.deleteUnitPhotoAction).toHaveBeenCalledWith(UNIT_ID, PHOTO_ID),
    );
  });

  it("deletes nothing on Cancel", async () => {
    renderItem(1, true, true);
    fireEvent.click(button("Delete"));
    await screen.findByText(PHOTO_DELETE_CONFIRM_TEXT);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.deleteUnitPhotoAction).not.toHaveBeenCalled();
  });
});
